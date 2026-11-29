import { Inject, Injectable, OnApplicationBootstrap, OnModuleDestroy, Type } from '@nestjs/common';
import { ModuleRef } from '@nestjs/core';
import { ENTRY_TYPES, EntryType } from '../types';
import { NestLensConfig, NESTLENS_CONFIG } from '../nestlens.config';
import { waitingWatchersWarning } from '../startup-summary';
import { ReportsWatcherStatus, WatcherStatus, switchedOff, watcherDocs } from './watcher-status';
import { InternalLogger } from '../core/internal-logger';

/** A key of `watchers` in the configuration. */
export type WatcherOption = keyof NonNullable<NestLensConfig['watchers']>;

/** Where the status of one entry type comes from. */
export interface WatcherStatusSource {
  option: WatcherOption;
  /** The class that reports it; absent from the container when its watcher is off. */
  reporter: Type<ReportsWatcherStatus>;
  /** The watcher's documentation page, `watchers/request`. */
  page: string;
}

export type WatcherStatusSources = Record<EntryType, WatcherStatusSource>;

/** How long the startup report waits for first connections to settle. */
const SETTLE_MS = 2_000;
const SETTLE_POLL_MS = 50;
/** How often a connection watcher's status is read after startup. */
const FOLLOW_MS = 1_000;

/** The table in `watcher-status.registry.ts`, provided as a value so this file imports no watcher. */
export const WATCHER_STATUS_SOURCES = Symbol('NESTLENS_WATCHER_STATUS_SOURCES');

export interface WatcherStatusReport extends WatcherStatus {
  type: EntryType;
  /** The option that switches it, `watchers.httpClient`. */
  option: string;
}

/**
 * Every watcher's status in one place, and the startup warning for the ones
 * that are switched on and recording nothing.
 *
 * Each status is read from the watcher when it is asked for: a field or two,
 * so it costs nothing until the API or the startup report asks, and a host
 * attached later — a `setupQueue()` call, a first `trackCheck()` — shows the
 * moment it happens.
 *
 * The report waits for the end of the bootstrap phase rather than running in
 * a hook of its own. Nest runs `onApplicationBootstrap` module by module,
 * ordered by import distance, and that order has changed between majors; the
 * query watcher attaches in that phase, a module below this one, so a report
 * from any single hook said `query` was recording nothing in an application
 * whose queries it was about to record. Each part of NestLens that attaches
 * during bootstrap holds the report from its constructor, before any hook has
 * run, and lets go when its own hook is done; the last to let go prints it.
 */
@Injectable()
export class WatcherStatusService implements OnApplicationBootstrap, OnModuleDestroy {
  private readonly logger = new InternalLogger('NestLens');
  /** This service's own hold is the first. */
  private holds = 1;
  private reported = false;
  /** The settling poll, then the follow interval; one at a time. */
  private timer?: NodeJS.Timeout;
  private reporters?: Map<EntryType, ReportsWatcherStatus | undefined>;

  constructor(
    @Inject(WATCHER_STATUS_SOURCES)
    private readonly sources: WatcherStatusSources,
    @Inject(NESTLENS_CONFIG)
    private readonly config: NestLensConfig,
    private readonly moduleRef: ModuleRef,
  ) {}

  /** Holds the startup report back until the function it returns is called. */
  holdStartupReport(): () => void {
    if (this.reported) return () => undefined;

    this.holds += 1;
    let released = false;

    return () => {
      if (released) return;
      released = true;
      this.release();
    };
  }

  onApplicationBootstrap(): void {
    this.release();
  }

  statuses(): WatcherStatusReport[] {
    const reporters = this.resolveReporters();

    return ENTRY_TYPES.map((type) => {
      const source = this.sources[type];
      const status = reporters.get(type)?.watcherStatus() ?? switchedOff(watcherDocs(source.page));

      return { type, option: `watchers.${source.option}`, ...status };
    });
  }

  private release(): void {
    this.holds -= 1;
    if (this.holds > 0 || this.reported) return;

    this.reported = true;
    this.reportWhenSettled(Date.now());
  }

  /**
   * The startup report, once no watcher is still making a first connection.
   *
   * At the end of bootstrap a Redis client and a queue's QueueEvents are
   * still connecting, which is not a fault and reads as recording — so a
   * Redis that was down at boot was not in the report: it had not failed yet.
   * The report now waits for those to connect or fail, polling on an unref'd
   * timer and never holding the bootstrap, at most `SETTLE_MS`; one still
   * connecting then is listed as not having connected. With nothing
   * settling it prints at once, as before.
   */
  private reportWhenSettled(started: number): void {
    const settling = this.connectionWatchers().filter(
      ({ reporter }) => reporter.connectionState?.() === 'settling',
    );
    if (settling.length > 0 && Date.now() - started < SETTLE_MS) {
      this.timer = setTimeout(() => this.reportWhenSettled(started), SETTLE_POLL_MS);
      this.timer.unref?.();
      return;
    }

    const stillSettling = new Set(settling.map(({ type }) => type));
    const statuses = this.statuses().map((status) =>
      stillSettling.has(status.type)
        ? {
            ...status,
            state: 'waiting' as const,
            reason: `${status.reason} It has not connected within ${SETTLE_MS / 1000} s.`,
          }
        : status,
    );

    const waiting = statuses.filter((status) => status.state === 'waiting');
    if (waiting.length > 0) {
      this.logger.warn(waitingWatchersWarning(waiting, this.config));
    }

    this.follow(statuses);
  }

  /**
   * After the report: a connection watcher that starts recording nothing says
   * so once, and once more when it records again. Read on an unref'd timer;
   * a watcher that stays as it is says nothing more.
   *
   * Only a connection watcher that is on is followed, and on each tick only
   * one with a host is asked for its status: the redis and job watchers are
   * provided in every application, off ones included, and the loop used to
   * read every watcher's status each second for them.
   */
  private follow(reported: WatcherStatusReport[]): void {
    const on = new Set(reported.filter(({ state }) => state !== 'off').map(({ type }) => type));
    const watched = this.connectionWatchers().filter(({ type }) => on.has(type));
    if (watched.length === 0) return;

    const last = new Map(
      reported.filter(({ type }) => on.has(type)).map(({ type, state }) => [type, state]),
    );

    const check = (): void => {
      for (const { type, reporter } of watched) {
        if (reporter.followsConnection?.() === false) {
          last.delete(type);
          continue;
        }

        const status = reporter.watcherStatus();
        const option = `watchers.${this.sources[type].option}`;
        const before = last.get(type);
        last.set(type, status.state);
        if (before === 'recording' && status.state === 'waiting') {
          this.logger.warn(
            `${option} is recording nothing now: ${status.reason} Fix: ${status.docs}`,
          );
        } else if (before === 'waiting' && status.state === 'recording') {
          this.logger.log(`${option} is recording again.`);
        }
      }
    };

    this.timer = setInterval(check, FOLLOW_MS);
    this.timer.unref?.();
  }

  onModuleDestroy(): void {
    if (this.timer) clearTimeout(this.timer);
    this.timer = undefined;
  }

  /** The watchers whose status follows a connection. */
  private connectionWatchers(): { type: EntryType; reporter: ReportsWatcherStatus }[] {
    return [...this.resolveReporters()]
      .filter(
        (entry): entry is [EntryType, ReportsWatcherStatus] =>
          typeof entry[1]?.connectionState === 'function',
      )
      .map(([type, reporter]) => ({ type, reporter }));
  }

  /**
   * Found once, after every provider exists. A watcher that is off may not be
   * provided at all — the request watcher with `request: false`, the GraphQL
   * watcher unless it is on — and that absence is its status.
   */
  private resolveReporters(): Map<EntryType, ReportsWatcherStatus | undefined> {
    if (this.reporters) return this.reporters;

    this.reporters = new Map(
      ENTRY_TYPES.map((type) => [type, this.find(this.sources[type].reporter)] as const),
    );

    return this.reporters;
  }

  private find(reporter: Type<ReportsWatcherStatus>): ReportsWatcherStatus | undefined {
    try {
      return this.moduleRef.get(reporter, { strict: false });
    } catch {
      return undefined;
    }
  }
}
