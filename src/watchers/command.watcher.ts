import { Inject, Injectable, OnModuleDestroy, OnModuleInit, Optional } from '@nestjs/common';
import { ModuleRef } from '@nestjs/core';
import { CollectorService } from '../core/collector.service';
import { HostToken, HostWatcherLifecycle, attachHosts } from './host-token';
import { CommandWatcherConfig, NestLensConfig, NESTLENS_CONFIG } from '../nestlens.config';
import { CommandEntry, CommandKind } from '../types';
import { resolveWatcherConfig } from './watcher-config';
import { ReportsWatcherStatus, WatcherStatus, hostWatcherStatus } from './watcher-status';
import { capturePayload } from './capture-payload';
import { notCaptured } from './not-captured';
import { InternalLogger } from '../core/internal-logger';
import { MethodOutcome, wrapMethodPreservingShape } from './wrap-method';

/** The @nestjs/cqrs CommandBus surface this watcher touches. */
interface CommandBusLike {
  /** `@nestjs/cqrs` 11 and later take a context as well: `execute(command, context?)`. */
  execute?: (command: unknown, ...rest: unknown[]) => Promise<unknown>;
}

/**
 * Token for injecting NestJS CQRS CommandBus
 *
 * Not needed with `@nestjs/cqrs`: its CommandBus, QueryBus and EventBus are
 * found where CqrsModule provides them. A bus provided here is recorded as a
 * CommandBus as well — once, if it is the same object.
 */
export const NESTLENS_COMMAND_BUS = Symbol('NESTLENS_COMMAND_BUS');

/** One of the three buses, and what is recorded of it. */
interface Bus {
  readonly kind: CommandKind;
  /** The class `@nestjs/cqrs` provides it as, which is also its token. */
  readonly className: 'CommandBus' | 'QueryBus' | 'EventBus';
  readonly methods: readonly string[];
}

const BUSES: readonly Bus[] = [
  { kind: 'command', className: 'CommandBus', methods: ['execute'] },
  { kind: 'query', className: 'QueryBus', methods: ['execute'] },
  { kind: 'event', className: 'EventBus', methods: ['publish', 'publishAll'] },
];

/**
 * The bus classes of the `@nestjs/cqrs` the application resolves, or none.
 *
 * Required here, when the watcher is switched on, rather than imported: the
 * package is an optional peer, and an application without it must start.
 */
const cqrsBusClasses = (): Partial<Record<Bus['className'], HostToken>> => {
  try {
    const cqrs = require('@nestjs/cqrs') as Partial<Record<Bus['className'], HostToken>>;
    return { CommandBus: cqrs.CommandBus, QueryBus: cqrs.QueryBus, EventBus: cqrs.EventBus };
  } catch {
    return {};
  }
};

type RecordEntry = (
  kind: CommandKind,
  status: CommandEntry['payload']['status'],
  message: unknown,
  outcome?: { duration?: number; result?: unknown; error?: unknown },
) => void;

/**
 * One bus of one application, wrapped: its methods replaced with ones that
 * record and call through, and put back exactly as they were found.
 */
class BusRecording implements HostWatcherLifecycle {
  /** For each replaced method, whether the bus had it as its own property. */
  private readonly replaced = new Map<string, { own: boolean; value: unknown }>();

  constructor(
    private readonly host: Record<string, unknown>,
    private readonly bus: Bus,
    private readonly record: RecordEntry,
  ) {}

  get recording(): boolean {
    return this.replaced.size > 0;
  }

  get kind(): CommandKind {
    return this.bus.kind;
  }

  onModuleInit(): void {
    for (const name of this.bus.methods) {
      const original = this.host[name];
      if (typeof original !== 'function') continue;

      this.replaced.set(name, {
        own: Object.prototype.hasOwnProperty.call(this.host, name),
        value: original,
      });
      this.host[name] = this.wrap(
        name,
        (original as (...args: unknown[]) => unknown).bind(this.host),
      );
    }
  }

  onModuleDestroy(): void {
    for (const [name, { own, value }] of this.replaced) {
      // A method the bus inherits goes back to being inherited: assigning the
      // prototype's function as its own property is not the object it was.
      if (own) this.host[name] = value;
      else delete this.host[name];
    }
    this.replaced.clear();
  }

  /**
   * Every argument goes through untouched: `@nestjs/cqrs` 11 and later pass an
   * `AsyncContext` after the command or query, and an EventBus a dispatcher
   * context and an `AsyncContext` after the event. A wrapper of `(command)`
   * once dropped the context, and the handler got `undefined`.
   */
  private wrap(
    name: string,
    original: (...args: unknown[]) => unknown,
  ): (...args: unknown[]) => unknown {
    const { kind } = this.bus;

    if (name === 'execute') {
      // One entry per execution, when it settles, with how it ended. An
      // `executing` entry recorded beforehand was never updated: every
      // command and query was two entries, and the QueryBus is the busiest.
      return wrapMethodPreservingShape(
        original,
        ({ args, result, error, durationMs }: MethodOutcome) =>
          error === undefined
            ? this.record(kind, 'completed', args[0], { duration: durationMs, result })
            : this.record(kind, 'failed', args[0], { duration: durationMs, error }),
      );
    }

    // An event is recorded once, when the bus takes it. Its handlers run on
    // the bus's own stream after that, and a failing one goes to the
    // UnhandledExceptionBus, not back to the caller of `publish`.
    const each = (args: unknown[]): unknown[] =>
      name === 'publishAll' ? (Array.isArray(args[0]) ? args[0] : []) : [args[0]];

    return wrapMethodPreservingShape(original, ({ args, error }: MethodOutcome) => {
      for (const event of each(args)) {
        if (error === undefined) this.record(kind, 'completed', event);
        else this.record(kind, 'failed', event, { error });
      }
    });
  }
}

/**
 * CommandWatcher records the buses of `@nestjs/cqrs`: each command and query
 * the CommandBus and QueryBus execute, and each event the EventBus publishes —
 * as `command` entries told apart by `kind`.
 *
 * The buses are found where CqrsModule provides them; nothing has to be handed
 * over. A command a saga dispatches goes through the CommandBus, so it is
 * recorded as any other.
 */
@Injectable()
export class CommandWatcher implements OnModuleInit, OnModuleDestroy, ReportsWatcherStatus {
  private readonly logger = new InternalLogger(CommandWatcher.name);
  private readonly config: CommandWatcherConfig;
  /** Every bus this watcher has wrapped, of every kind. */
  private recordings: BusRecording[] = [];
  /** Whether a bus of each kind was found, wrapped or not. */
  private readonly found = new Set<CommandKind>();
  /** Gives back the hosts this watcher took; nothing, if it took none. */
  private releaseHosts: () => void = () => undefined;

  constructor(
    private readonly collector: CollectorService,
    @Inject(NESTLENS_CONFIG)
    private readonly nestlensConfig: NestLensConfig,
    @Optional()
    @Inject(NESTLENS_COMMAND_BUS)
    private readonly commandBus?: CommandBusLike,
    @Optional()
    private readonly moduleRef?: ModuleRef,
  ) {
    const watcherConfig = nestlensConfig.watchers?.command;
    this.config = resolveWatcherConfig(watcherConfig);
  }

  onModuleInit() {
    if (!this.config.enabled) {
      return;
    }

    // Built by hand there is no container to look in, and only the bus it
    // was given to record.
    const classes = this.moduleRef ? cqrsBusClasses() : {};
    const releases: (() => void)[] = [];

    for (const bus of BUSES) {
      const busClass = classes[bus.className];
      const tokens: HostToken[] = [
        ...(bus.kind === 'command' ? [NESTLENS_COMMAND_BUS] : []),
        ...(busClass ? [busClass] : []),
      ];
      if (tokens.length === 0) continue;

      const wrap = (host: unknown): BusRecording =>
        new BusRecording(host as Record<string, unknown>, bus, this.recordEntry);

      const attached = attachHosts<unknown, BusRecording>({
        injected: bus.kind === 'command' ? this.commandBus : undefined,
        moduleRef: this.moduleRef,
        token: tokens,
        logger: this.logger,
        watcher: bus.kind === 'command' ? 'CommandWatcher' : `CommandWatcher:${bus.kind}`,
        sibling: wrap,
      });
      releases.push(attached.release);

      if (attached.host === undefined || attached.host === null) continue;
      this.found.add(bus.kind);

      const first = wrap(attached.host);
      first.onModuleInit();
      this.recordings.push(first, ...attached.siblings);
    }

    this.releaseHosts = () => releases.forEach((release) => release());

    if (this.found.size === 0) {
      this.logger.debug(
        'CommandWatcher: no CQRS bus found. Import CqrsModule from @nestjs/cqrs to record ' +
          'commands, queries and events.',
      );
    }
  }

  watcherStatus(): WatcherStatus {
    const recorded = BUSES.filter(({ kind }) =>
      this.recordings.some((recording) => recording.recording && recording.kind === kind),
    ).map(({ className }) => className);

    return hostWatcherStatus({
      enabled: this.config.enabled === true,
      page: 'watchers/command',
      section: 'setup',
      recording: recorded.length > 0 ? `Recording the ${listed(recorded)}.` : undefined,
      unusable:
        this.found.size > 0
          ? 'A CQRS bus was found, and has none of execute(), publish() or publishAll() to record.'
          : undefined,
      missing:
        'No CommandBus, QueryBus or EventBus was found: CqrsModule from @nestjs/cqrs is not ' +
        'imported, and nothing is provided under NESTLENS_COMMAND_BUS.',
    });
  }

  /**
   * Puts back what it replaced.
   *
   * The wrappers live on objects the application owns and keeps, so closing
   * the module has to give them back. Otherwise the host goes on calling
   * through a watcher whose collector is gone — and where a process builds the
   * module more than once against the same object, as tests and
   * `nest start --hmr` do, each round wraps the last: one call, one entry per
   * layer.
   */
  onModuleDestroy(): void {
    for (const recording of this.recordings) recording.onModuleDestroy();
    this.recordings = [];
    this.found.clear();
    this.releaseHosts();
    this.releaseHosts = () => undefined;
  }

  private readonly recordEntry: RecordEntry = (kind, status, message, outcome = {}) => {
    const error = outcome.error;
    const recordsPayload = this.config.capturePayload !== false;
    // `metadata` is read out of the message, so it is the payload's content
    // and is recorded only where that is: recorded apart from it,
    // `capturePayload: false` still stored the user a command named, under
    // `metadata.userId`, and `maxPayloadSize: 0` — the size, never the
    // content — stored it too. It is masked by the payload's terms.
    const recordsContent = recordsPayload && this.config.maxPayloadSize !== 0;
    // What the handler returned is the application's content too: with the
    // payload off and nothing said about the result, a raw user id came back
    // in `result`. It follows `capturePayload` unless `captureResult` is set.
    const recordsResult = this.config.captureResult ?? recordsPayload;
    const payload: CommandEntry['payload'] = {
      name: this.getMessageName(message, kind),
      kind,
      handler: this.getHandlerName(message),
      status,
      duration:
        outcome.duration !== undefined && outcome.duration > 0 ? outcome.duration : undefined,
      payload: recordsPayload ? this.captureData(message) : undefined,
      result:
        recordsResult && status === 'completed' ? this.captureData(outcome.result) : undefined,
      error:
        error === undefined ? undefined : error instanceof Error ? error.message : String(error),
      metadata: recordsContent ? this.extractMetadata(message) : undefined,
      ...notCaptured(
        { field: 'payload', option: 'watchers.command.capturePayload', on: recordsPayload },
        {
          field: 'result',
          option: 'watchers.command.captureResult',
          on: recordsResult,
          // A published event returns nothing; a failed execution has no result.
          applies: status === 'completed' && kind !== 'event',
        },
      ),
    };

    void this.collector.collect('command', payload);
  };

  private getMessageName(message: unknown, kind: CommandKind): string {
    const unknown = `Unknown${kind[0]?.toUpperCase()}${kind.slice(1)}`;
    if (!message) return unknown;

    if (typeof message === 'object' && message.constructor) {
      return message.constructor.name;
    }

    return unknown;
  }

  private getHandlerName(command: unknown): string | undefined {
    try {
      if (typeof command === 'object' && command !== null) {
        // Try to extract handler information if available
        // This is a best-effort approach as handler info might not be directly accessible
        const handler = (command as Record<string, unknown>).handler;
        if (handler && typeof handler === 'string') {
          return handler;
        }
      }
      return undefined;
    } catch {
      return undefined;
    }
  }

  private captureData(data: unknown): unknown {
    // 64KB default; 0 captures nothing.
    return capturePayload(data, this.config.maxPayloadSize ?? 64 * 1024);
  }

  private extractMetadata(command: unknown): Record<string, unknown> | undefined {
    try {
      if (typeof command === 'object' && command !== null) {
        const metadata: Record<string, unknown> = {};

        // Extract common metadata fields if they exist
        const cmd = command as Record<string, unknown>;
        if (cmd.timestamp) metadata.timestamp = cmd.timestamp;
        if (cmd.userId) metadata.userId = cmd.userId;
        if (cmd.correlationId) metadata.correlationId = cmd.correlationId;
        if (cmd.version) metadata.version = cmd.version;

        return Object.keys(metadata).length > 0 ? metadata : undefined;
      }
      return undefined;
    } catch {
      return undefined;
    }
  }
}

/** `A`, `A and B`, `A, B and C`. */
const listed = (names: readonly string[]): string =>
  names.length <= 1
    ? (names[0] ?? '')
    : `${names.slice(0, -1).join(', ')} and ${names[names.length - 1]}`;
