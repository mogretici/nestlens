import { readFileSync } from 'fs';
import { dirname, join } from 'path';
import {
  Inject,
  Injectable,
  OnApplicationBootstrap,
  OnModuleDestroy,
  OnModuleInit,
  Optional,
} from '@nestjs/common';
import { DiscoveryService } from '@nestjs/core';
import { CollectorService } from '../core/collector.service';
import { ScheduleWatcherConfig, NestLensConfig, NESTLENS_CONFIG } from '../nestlens.config';
import { ScheduleEntry } from '../types';
import { resolveWatcherConfig } from './watcher-config';
import { WrappedMethods } from './wrap-method';
import { isThenable } from '../core/thenable';
import { ReportsWatcherStatus, WatcherStatus, switchedOff, watcherDocs } from './watcher-status';
import { WatcherStatusService } from './watcher-status.service';
import { InternalLogger } from '../core/internal-logger';

/** One scheduled callback, as `@nestjs/schedule`'s orchestrator stores it. */
interface ScheduledTarget {
  target: (...args: unknown[]) => unknown;
  timeout?: number;
}

type ScheduledStore = Record<string, ScheduledTarget> | undefined;

/**
 * The part of a `cron` job this watcher touches.
 *
 * `@nestjs/schedule` is an optional peer, so its types cannot be imported —
 * this describes the runtime shape instead, and every field is probed before
 * use because it has changed across versions.
 */
interface CronJobLike {
  fireOnTick: () => unknown;
  cronTime?: { source?: unknown };
  nextDate?: () => unknown;
  /** What `fireOnTick` calls, in `cron` 2, 3 and 4 alike. */
  _callbacks?: unknown[];
  /** cron 3 and 4: a tick returns early while one of these runs is going. */
  waitForCompletion?: boolean;
  _isCallbackRunning?: boolean;
}

/** How one callback of a tick ended; never a rejection. */
type CallbackOutcome = { failed: false } | { failed: true; error: unknown };

interface SchedulerRegistryLike {
  getCronJobs(): Map<string, CronJobLike>;
  getIntervals(): string[];
  getTimeouts(): string[];
  addCronJob?: (name: string, job: CronJobLike, ...rest: unknown[]) => unknown;
}

function isSchedulerRegistry(obj: unknown): obj is SchedulerRegistryLike {
  if (!obj || typeof obj !== 'object') return false;
  const candidate = obj as Partial<SchedulerRegistryLike>;

  return (
    typeof candidate.getCronJobs === 'function' &&
    typeof candidate.getIntervals === 'function' &&
    typeof candidate.getTimeouts === 'function'
  );
}

/**
 * `nextDate()` returns a Luxon `DateTime` on cron v3 (shipped with
 * `@nestjs/schedule` v4+) and a plain `Date` on older releases.
 */
function toIsoString(value: unknown): string | undefined {
  if (value instanceof Date) return value.toISOString();
  if (!value || typeof value !== 'object') return undefined;

  const candidate = value as { toISO?: () => string | null; toISOString?: () => string };

  if (typeof candidate.toISO === 'function') return candidate.toISO() ?? undefined;
  if (typeof candidate.toISOString === 'function') return candidate.toISOString();

  return undefined;
}

@Injectable()
export class ScheduleWatcher
  implements OnModuleInit, OnApplicationBootstrap, OnModuleDestroy, ReportsWatcherStatus
{
  private readonly logger = new InternalLogger(ScheduleWatcher.name);
  private readonly config: ScheduleWatcherConfig;
  private readonly wrappedJobs = new Set<string>(); // Track which jobs we've already wrapped
  private schedulerRegistry?: SchedulerRegistryLike;
  private wrappedRegistry?: WrappedMethods;
  private wrappedOrchestrator?: WrappedMethods;
  /** Every scheduled callback replaced, so it can be put back. */
  private readonly wrappedTargets = new Map<ScheduledTarget, ScheduledTarget['target']>();
  /** Every job whose error handler was chained, and what was there before. */
  private readonly wrappedErrorHandlers = new Map<CronJobLike, unknown>();
  /** Every cron job whose tick was replaced, so it can be put back. */
  private readonly wrappedTicks = new Map<CronJobLike, () => unknown>();
  /** For every job, each wrapper put in its `_callbacks` and the callback it stands for. */
  private readonly wrappedCallbacks = new Map<CronJobLike, Map<unknown, unknown>>();
  /** The registry is found during bootstrap, so the startup report waits for it. */
  private readonly releaseStartupReport: () => void;

  constructor(
    private readonly collector: CollectorService,
    private readonly discoveryService: DiscoveryService,
    @Inject(NESTLENS_CONFIG)
    private readonly nestlensConfig: NestLensConfig,
    @Optional() statusService?: WatcherStatusService,
  ) {
    const watcherConfig = nestlensConfig.watchers?.schedule;
    this.config = resolveWatcherConfig(watcherConfig);
    this.releaseStartupReport = statusService?.holdStartupReport() ?? (() => undefined);
  }

  watcherStatus(): WatcherStatus {
    if (!this.config.enabled) return switchedOff(watcherDocs('watchers/schedule'));

    const docs = watcherDocs('watchers/schedule#requirements');

    if (this.schedulerRegistry || this.wrappedOrchestrator) {
      return {
        state: 'recording',
        reason: "Recording what @nestjs/schedule's ScheduleModule runs.",
        docs,
      };
    }

    return {
      state: 'waiting',
      reason:
        'ScheduleModule.forRoot() from @nestjs/schedule is not imported, so nothing is scheduled to record.',
      docs,
    };
  }

  onApplicationBootstrap(): void {
    try {
      this.attachToRegistry();
    } finally {
      this.releaseStartupReport();
    }
  }

  private attachToRegistry(): void {
    if (!this.config.enabled) {
      return;
    }

    // @nestjs/schedule's SchedulerRegistry is provided by the global ScheduleModule.
    // Discover it at bootstrap instead of injecting it directly, which keeps
    // @nestjs/schedule an optional peer.
    this.schedulerRegistry = this.findSchedulerRegistry();

    if (!this.schedulerRegistry) {
      this.logger.debug(
        'ScheduleWatcher: SchedulerRegistry not found. ' +
          'To enable schedule tracking, install @nestjs/schedule and import ScheduleModule.forRoot().',
      );
      return;
    }

    this.setupInterceptors();
  }

  /**
   * Tracks `@Interval` and `@Timeout`, which nothing was doing.
   *
   * Only `@Cron` was ever recorded. The two others were reached for through
   * the registry, which holds the *timer handles* — there is no callback on a
   * `Timeout` object to wrap — so the watcher logged
   * "registered but cannot be wrapped" and moved on. The payload has declared
   * `interval` and `timeout` fields the whole time, documented as "reserved,
   * not currently populated", and the watcher's own page shows both decorators
   * in its examples.
   *
   * The callback does exist one layer up. `@nestjs/schedule` keeps every
   * scheduled method on its `SchedulerOrchestrator` and turns them into timers
   * in `mountIntervals` and `mountTimeouts`, which run in its
   * `onApplicationBootstrap`. Replacing those two methods puts a wrapper around
   * each target before `setInterval` ever sees it.
   *
   * This runs in `onModuleInit` on purpose: Nest completes every module's
   * `onModuleInit` before it starts any `onApplicationBootstrap`, so being
   * early enough is a guarantee rather than a question of module order — which
   * is what made the cron half of this watcher record nothing on NestJS 9 and
   * 10 until it was moved.
   */
  onModuleInit(): void {
    if (!this.config.enabled) {
      return;
    }

    const orchestrator = this.findSchedulerOrchestrator();
    if (!orchestrator) {
      return;
    }

    this.wrappedOrchestrator = new WrappedMethods(
      orchestrator as unknown as Record<string, unknown>,
    );

    const mounts: [string, 'intervals' | 'timeouts'][] = [
      ['mountIntervals', 'intervals'],
      ['mountTimeouts', 'timeouts'],
    ];

    for (const [method, store] of mounts) {
      this.wrappedOrchestrator.replace(method, (original) => {
        return (...args: unknown[]): unknown => {
          this.trackScheduled(orchestrator[store], store);
          return (original as (...a: unknown[]) => unknown)(...args);
        };
      });
    }
  }

  /**
   * Puts a wrapper around each stored callback, before it becomes a timer.
   */
  private trackScheduled(
    store: Record<string, ScheduledTarget> | undefined,
    kind: 'intervals' | 'timeouts',
  ): void {
    if (!store) return;

    for (const [name, options] of Object.entries(store)) {
      if (typeof options?.target !== 'function' || this.wrappedTargets.has(options)) {
        continue;
      }

      const original = options.target;
      this.wrappedTargets.set(options, original);

      const every =
        kind === 'intervals' ? { interval: options.timeout } : { timeout: options.timeout };

      options.target = (...args: unknown[]): unknown => {
        const started = Date.now();
        this.collectEntry(name, 'started', 0, undefined, undefined, undefined, every);

        const finish = (error?: unknown): void => {
          this.collectEntry(
            name,
            error ? 'failed' : 'completed',
            Date.now() - started,
            error ? (error instanceof Error ? error.message : String(error)) : undefined,
            undefined,
            undefined,
            every,
          );
        };

        try {
          const result = original(...args);

          if (isThenable(result)) {
            return result.then(
              (value) => {
                finish();
                return value;
              },
              (error: unknown) => {
                finish(error);
                throw error;
              },
            );
          }

          finish();
          return result;
        } catch (error) {
          finish(error);
          throw error;
        }
      };
    }
  }

  private findSchedulerOrchestrator(): Record<string, ScheduledStore> | undefined {
    for (const wrapper of this.discoveryService.getProviders()) {
      const instance = wrapper.instance as Record<string, unknown> | undefined;

      if (instance?.constructor?.name === 'SchedulerOrchestrator') {
        return instance as unknown as Record<string, ScheduledStore>;
      }
    }

    return undefined;
  }

  private findSchedulerRegistry(): SchedulerRegistryLike | undefined {
    for (const wrapper of this.discoveryService.getProviders()) {
      const instance: unknown = wrapper.instance;
      if (isSchedulerRegistry(instance)) {
        return instance;
      }
    }
    return undefined;
  }

  private setupInterceptors(): void {
    const registry = this.schedulerRegistry;
    if (!registry) return;

    try {
      // Order matters: start intercepting before sweeping, so a job registered
      // between the two is not missed.
      this.interceptRegistrations(registry);

      const cronJobs = registry.getCronJobs();
      cronJobs.forEach((job, name) => {
        this.wrapCronJob(name, job);
      });

      this.logger.log(
        `Schedule interceptors installed (${cronJobs.size} cron jobs, ` +
          `${registry.getIntervals().length} intervals, ${registry.getTimeouts().length} timeouts)`,
      );
    } catch (error) {
      this.logger.warn(`Failed to setup schedule interceptors: ${error}`);
    }
  }

  /**
   * Wraps jobs as they are registered, rather than relying on them already
   * being there.
   *
   * `@nestjs/schedule` adds cron jobs to the registry from its own
   * `onApplicationBootstrap` — the same lifecycle phase this watcher runs in —
   * so which one goes first depends on the module graph. On NestJS 9 and 10
   * this watcher ran first and swept an empty registry, and schedule tracking
   * silently recorded nothing. Hooking the registration removes the ordering
   * question, and it also catches jobs an application adds at runtime, which a
   * bootstrap-time sweep alone would never see.
   */
  private interceptRegistrations(registry: SchedulerRegistryLike): void {
    this.wrappedRegistry = new WrappedMethods(registry as unknown as Record<string, unknown>);

    this.wrappedRegistry.replace('addCronJob', (original) => {
      return (name: string, job: CronJobLike, ...rest: unknown[]): unknown => {
        const result = (original as (...args: unknown[]) => unknown)(name, job, ...rest);
        this.wrapCronJob(name, job);
        return result;
      };
    });
  }

  /**
   * Puts the registry and every job back the way they were.
   *
   * The registry is a singleton the application owns, and the cron jobs on it
   * outlive the module: without this a closed application goes on ticking
   * through a watcher whose collector is gone, and a process that builds the
   * module more than once against the same registry — tests, `nest start
   * --hmr` — wraps each round on top of the last. Measured at three lifecycles:
   * one tick, six entries.
   */
  onModuleDestroy(): void {
    this.wrappedRegistry?.restore();
    this.wrappedRegistry = undefined;

    this.wrappedOrchestrator?.restore();
    this.wrappedOrchestrator = undefined;

    for (const [options, target] of this.wrappedTargets) {
      options.target = target;
    }
    this.wrappedTargets.clear();

    for (const [job, fireOnTick] of this.wrappedTicks) {
      job.fireOnTick = fireOnTick as CronJobLike['fireOnTick'];
    }

    // Slot by slot, and only where the wrapper still is: a callback the
    // application added or removed since is left as it is.
    for (const [job, wrappers] of this.wrappedCallbacks) {
      const callbacks = job._callbacks;
      if (!Array.isArray(callbacks)) continue;
      callbacks.forEach((callback, index) => {
        if (wrappers.has(callback)) callbacks[index] = wrappers.get(callback);
      });
    }
    this.wrappedCallbacks.clear();

    for (const [job, handler] of this.wrappedErrorHandlers) {
      const holder = job as unknown as Record<string, unknown>;
      if (handler === undefined) delete holder.errorHandler;
      else holder.errorHandler = handler;
    }
    this.wrappedErrorHandlers.clear();

    this.wrappedTicks.clear();
    this.wrappedJobs.clear();
  }

  /**
   * Follows one cron job's ticks.
   *
   * The tick's own error never escapes it: `cron` catches everything inside
   * `fireOnTick` and hands it to the job's `errorHandler`, or prints it. Worse,
   * for an async callback it does that only once the callback settles, and
   * without `waitForCompletion` — the default — `fireOnTick` has returned long
   * before. Watching the tick and the handler, a failed async run was recorded
   * `completed` in a millisecond and its error was lost.
   *
   * So the outcome is taken from the callbacks themselves. Each one `cron`
   * holds is wrapped to report how it ended, synchronously or when its promise
   * settles, without changing what it returns or throws; the run is recorded
   * when every callback of that tick has settled, failed if one failed, and
   * timed to then. A job whose callbacks cannot be reached falls back to the
   * error handler, as before.
   *
   * A job registered through `@Cron` is caught a second time, by
   * `@nestjs/schedule`'s own try/catch around the decorated method, so its
   * callback never fails. Those failures are Nest logger output, which the log
   * watcher records.
   */
  private wrapCronJob(name: string, job: CronJobLike | undefined): void {
    if (this.wrappedJobs.has(name)) return;
    this.wrappedJobs.add(name);

    if (!job || typeof job.fireOnTick !== 'function') return;

    const originalFireOnTick = job.fireOnTick.bind(job);
    this.wrappedTicks.set(job, job.fireOnTick as () => unknown);

    /** Where the callbacks of the tick in progress report how they ended. */
    let outcomesOfRun: Promise<CallbackOutcome>[] | undefined;
    const report = (outcome: Promise<CallbackOutcome>): void => void outcomesOfRun?.push(outcome);
    const observesCallbacks = this.wrapCallbacks(job, report);

    /** Set by the error handler below, read by the tick that caused it. */
    let failure: unknown;
    /**
     * How many runs of this job are going at once.
     *
     * `cron` fires on schedule whether or not the previous tick has finished,
     * so a job that takes longer than its interval overlaps itself — and the
     * error handler is per job, not per run. With one failure shared between
     * them, the run that finished first took the other's error and the run
     * that actually failed was recorded as completed. Where nothing can say
     * which run an error belongs to, it is recorded on its own instead.
     */
    let inFlight = 0;

    if (!observesCallbacks) {
      this.chainErrorHandler(job, (error) => {
        if (inFlight <= 1) {
          failure = error;
          return;
        }

        this.collectEntry(
          name,
          'failed',
          0,
          error instanceof Error ? error.message : String(error),
          this.getCronPattern(job),
        );
      });
    }

    job.fireOnTick = async (): Promise<void> => {
      // A tick cron is about to skip, because the previous run of a
      // `waitForCompletion` job is still going, runs nothing: not a run.
      if (job.waitForCompletion === true && job._isCallbackRunning === true) {
        await originalFireOnTick();
        return;
      }

      // A callback added since the last tick (`job.addCallback()`) is watched too.
      if (observesCallbacks) this.wrapCallbacks(job, report);

      const startTime = Date.now();
      inFlight += 1;
      if (inFlight === 1) {
        failure = undefined;
      }

      this.collectEntry(name, 'started', 0, undefined, this.getCronPattern(job));

      const finish = (error: unknown): void => {
        const duration = Date.now() - startTime;

        this.collectEntry(
          name,
          error ? 'failed' : 'completed',
          duration,
          error ? (error instanceof Error ? error.message : String(error)) : undefined,
          this.getCronPattern(job),
          error ? undefined : this.getNextRun(job),
        );
      };

      const outcomes: Promise<CallbackOutcome>[] = [];
      const previous = outcomesOfRun;
      outcomesOfRun = outcomes;

      try {
        try {
          await originalFireOnTick();
        } finally {
          if (outcomesOfRun === outcomes) outcomesOfRun = previous;
        }

        if (observesCallbacks) {
          const failed = (await Promise.all(outcomes)).find((outcome) => outcome.failed);
          finish(failed?.failed ? failed.error : undefined);
        } else {
          // Only this run's failure: with another in flight, the error handler
          // has already recorded whatever it saw.
          finish(inFlight === 1 ? failure : undefined);
        }
      } catch (error) {
        // Only reachable where something else calls the tick directly, since
        // `cron` does not let one out of its own.
        finish(error);
        throw error;
      } finally {
        inFlight -= 1;
        if (inFlight === 0) {
          failure = undefined;
        }
      }
    };
  }

  /**
   * Replaces each callback `cron` will call for this job, and has not yet
   * been replaced, with one that reports how it ended. Answers whether the job
   * keeps its callbacks where they can be reached.
   */
  private wrapCallbacks(
    job: CronJobLike,
    report: (outcome: Promise<CallbackOutcome>) => void,
  ): boolean {
    const callbacks = job._callbacks;
    if (!Array.isArray(callbacks)) return false;

    const wrappers = this.wrappedCallbacks.get(job) ?? new Map<unknown, unknown>();
    this.wrappedCallbacks.set(job, wrappers);

    callbacks.forEach((callback, index) => {
      if (typeof callback !== 'function' || wrappers.has(callback)) return;
      const wrapper = observeCallback(
        callback as (...args: unknown[]) => unknown,
        report,
        (result) => consumedByCron(job, result),
      );
      wrappers.set(wrapper, callback);
      callbacks[index] = wrapper;
    });

    return true;
  }

  /**
   * Adds a listener to a job's error handler without replacing the caller's.
   */
  private chainErrorHandler(job: CronJobLike, observe: (error: unknown) => void): void {
    const holder = job as unknown as Record<string, unknown>;
    const existing = holder.errorHandler;

    if (this.wrappedErrorHandlers.has(job)) return;
    this.wrappedErrorHandlers.set(job, existing);

    holder.errorHandler = (error: unknown): unknown => {
      observe(error);
      return typeof existing === 'function'
        ? (existing as (e: unknown) => unknown)(error)
        : undefined;
    };
  }

  private getCronPattern(job: CronJobLike): string | undefined {
    const source = job.cronTime?.source;

    return typeof source === 'string' ? source : undefined;
  }

  private getNextRun(job: CronJobLike): string | undefined {
    if (typeof job.nextDate !== 'function') return undefined;

    try {
      return toIsoString(job.nextDate());
    } catch {
      return undefined;
    }
  }

  private collectEntry(
    name: string,
    status: 'started' | 'completed' | 'failed',
    duration?: number,
    error?: string,
    cron?: string,
    nextRun?: string,
    every?: { interval?: number; timeout?: number },
  ): void {
    const payload: ScheduleEntry['payload'] = {
      name,
      cron,
      status,
      duration,
      error,
      nextRun,
      interval: every?.interval,
      timeout: every?.timeout,
    };

    this.collector.collect('schedule', payload);
  }
}

/**
 * A callback that reports how it ended and otherwise behaves as `original`:
 * the same `this` and arguments, the same value or exception.
 *
 * An async callback's outcome is read through a promise derived from its own,
 * and that derived promise is what is returned — it settles exactly as the
 * callback's does. Attaching a handler to the callback's own promise and
 * returning it, as this first did, marked a rejection handled: `cron` 2 and 3
 * do not catch an async callback without `waitForCompletion`, and the
 * `unhandledRejection` the application would have seen disappeared.
 */
const observeCallback = (
  original: (...args: unknown[]) => unknown,
  report: (outcome: Promise<CallbackOutcome>) => void,
  consumedByCron: (result: unknown) => boolean,
): ((...args: unknown[]) => unknown) =>
  function (this: unknown, ...args: unknown[]): unknown {
    let result: unknown;
    try {
      result = original.apply(this, args);
    } catch (error) {
      report(Promise.resolve({ failed: true, error }));
      throw error;
    }

    if (!isThenable(result)) {
      report(Promise.resolve({ failed: false }));
      return result;
    }

    // A thenable that is not a native promise may be lazy — a PrismaPromise
    // runs its query only when `then` or `catch` is called. It is watched only
    // where cron consumes it anyway (see `consumedByCron`), through a promise
    // derived from it, which cron then consumes in its place: one execution,
    // and cron's own `catch` still gets the rejection. Where cron leaves it
    // alone it is handed back untouched and its outcome is not watched; the
    // run is recorded as completed. A native promise is already running, so
    // reading its outcome changes nothing.
    if (!(result instanceof Promise) && !consumedByCron(result)) {
      report(Promise.resolve({ failed: false }));
      return result;
    }

    let settle!: (outcome: CallbackOutcome) => void;
    report(new Promise<CallbackOutcome>((resolve) => (settle = resolve)));

    return Promise.resolve(result).then(
      (value) => {
        settle({ failed: false });
        return value;
      },
      (error: unknown) => {
        settle({ failed: true, error });
        throw error;
      },
    );
  };

/**
 * Whether cron itself calls into a thenable a callback returned.
 *
 * With `waitForCompletion` every cron awaits it. Without, cron calls `catch`
 * on an object with `then` from 4.3.4 on (job.js:126-139 in 4.4.0), and
 * earlier releases never touch it. That is told by the version of the `cron`
 * the job's class comes from, not by a field: cron 3.4 to 4.3.3 already give
 * every job an `errorHandler` and still leave the value alone (measured on
 * 3.5.0 and 4.3.0, which @nestjs/schedule 5.0 and 6.0.0/6.0.1 pin). Where the
 * version cannot be found the value is left alone, which never runs what
 * cron would not.
 */
const consumedByCron = (job: CronJobLike, result: unknown): boolean => {
  if (job.waitForCompletion === true) return true;
  return (
    typeof result === 'object' &&
    result !== null &&
    typeof (result as { catch?: unknown }).catch === 'function' &&
    cronCatchesThenables((job as { constructor?: unknown }).constructor)
  );
};

const catchesByClass = new WeakMap<object, boolean>();

/** Whether the `cron` that defines this job class is 4.3.4 or later; read once per class. */
const cronCatchesThenables = (jobClass: unknown): boolean => {
  if (typeof jobClass !== 'function') return false;
  const known = catchesByClass.get(jobClass);
  if (known !== undefined) return known;

  const version = cronVersionOf(jobClass);
  const catches = version !== undefined && atLeast(version, [4, 3, 4]);
  catchesByClass.set(jobClass, catches);
  return catches;
};

/**
 * The version of the `cron` package whose module exports this class: the
 * loaded module that exports it, then the nearest `package.json` above it
 * named `cron`. Read without running anything of cron's.
 */
const cronVersionOf = (jobClass: object): string | undefined => {
  for (const loaded of Object.values(require.cache)) {
    let exported: unknown;
    try {
      const exports = loaded?.exports as { CronJob?: unknown } | undefined;
      exported = exports === jobClass ? jobClass : exports?.CronJob;
    } catch {
      continue;
    }
    if (exported !== jobClass || !loaded?.filename) continue;

    for (let directory = dirname(loaded.filename); ; directory = dirname(directory)) {
      try {
        const manifest = JSON.parse(readFileSync(join(directory, 'package.json'), 'utf8')) as {
          name?: unknown;
          version?: unknown;
        };
        if (manifest.name === 'cron' && typeof manifest.version === 'string') {
          return manifest.version;
        }
      } catch {
        // No package.json here; keep going up.
      }
      if (dirname(directory) === directory) break;
    }
  }
  return undefined;
};

const atLeast = (version: string, floor: [number, number, number]): boolean => {
  const parts = version.split(/[.-]/).slice(0, 3).map(Number);
  for (let i = 0; i < 3; i += 1) {
    const part = parts[i] ?? 0;
    if (part !== floor[i]) return part > floor[i];
  }
  return true;
};
