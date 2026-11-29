import {
  ConsoleLogger,
  Inject,
  Injectable,
  LoggerService,
  OnModuleDestroy,
  OnModuleInit,
} from '@nestjs/common';
import { CollectorService } from '../core/collector.service';
import { LogWatcherConfig, NestLensConfig, NESTLENS_CONFIG } from '../nestlens.config';
import { resolveWatcherConfig } from './watcher-config';
import { ReportsWatcherStatus, WatcherStatus, switchedOff, watcherDocs } from './watcher-status';
import { LogLevelName, LogRecorder } from './log-recorder';
import { bridgeOf, createLoggerBridge } from './logger-bridge';
import { applicationLogger, installApplicationLogger } from './application-logger';
import { PinoHooks, pinoHooks } from './log-pino';
import { NestLensWinstonTransport, WinstonTransportOptions, winstonTransport } from './log-winston';

const WRAP_FIX = 'app.useLogger(app.get(NestLensLogger).wrap(yourLogger))';

const THROUGH = {
  pino: 'the hooks pinoHooks() returned',
  winston: 'the transport winstonTransport() returned',
} as const;

const nameOf = (logger: object): string => logger.constructor?.name || 'logger';

/**
 * NestLens loggers of other applications in this process that found the
 * application logger already wrapped by one of them, in the order they did.
 *
 * Nest's `Logger` is process-wide, so one wrapper records every line; a
 * second would record each twice. When the one that wrapped it closes and
 * hands the logger back, the first still waiting wraps it in its place.
 */
const waitingForLogger: NestLensLogger[] = [];

/** The one logger every `Logger` call reaches, when there is one. */
const installedLogger = (current = applicationLogger()): LoggerService | undefined =>
  current.kind === 'installed' || current.kind === 'testing' ? current.logger : undefined;

@Injectable()
export class NestLensLogger
  extends ConsoleLogger
  implements ReportsWatcherStatus, OnModuleInit, OnModuleDestroy
{
  private readonly config: LogWatcherConfig & { enabled: boolean };
  private readonly recorder: LogRecorder;
  /** Set by the first call of any kind, so a logger taken by injection is seen in use. */
  private called = false;
  private readonly bridges = new WeakMap<object, LoggerService>();
  /** The application's logger as it was, and its wrapper, when `onModuleInit` installed one. */
  private autoWrapped?: { target: LoggerService; bridge: LoggerService };
  /** Set in `onModuleInit`, the one moment the application logger is wrapped without asking. */
  private initialised = false;
  /** The logging libraries handed a hook or a transport, in the order they were. */
  private readonly libraries = new Set<keyof typeof THROUGH>();

  constructor(
    collector: CollectorService,
    @Inject(NESTLENS_CONFIG)
    nestlensConfig: NestLensConfig,
  ) {
    super();
    this.config = resolveWatcherConfig(nestlensConfig.watchers?.log, { minLevel: 'log' });
    this.recorder = new LogRecorder(collector, this.config);
  }

  /**
   * The application's own logger, printing exactly as before, with every
   * line recorded as well.
   *
   * ```typescript
   * app.useLogger(app.get(NestLensLogger).wrap(app.get(Logger)));
   * ```
   *
   * The returned logger is `logger` in every respect but one: each `log`,
   * `error`, `warn`, `debug`, `verbose` and `fatal` call is recorded after the
   * logger has handled it. `NestLensLogger` itself, and a logger already
   * wrapped, are returned as they are, so no line is recorded twice.
   */
  wrap<T extends LoggerService>(logger: T): T {
    if (logger instanceof NestLensLogger || bridgeOf(logger)) return logger;

    const existing = this.bridges.get(logger);
    if (existing) return existing as T;

    const bridge = createLoggerBridge(logger, this, this.recorder);
    this.bridges.set(logger, bridge);

    return bridge;
  }

  /**
   * pino's `hooks` option, recording every line pino writes — `PinoLogger`,
   * `req.log` and a pino used directly, which never pass through Nest's
   * `Logger`:
   *
   * ```typescript
   * LoggerModule.forRootAsync({
   *   inject: [NestLensLogger],
   *   useFactory: (nestLens: NestLensLogger) => ({
   *     pinoHttp: { hooks: nestLens.pinoHooks() },
   *   }),
   * });
   * ```
   *
   * An application's own `logMethod` is passed in and runs first; what it
   * hands pino is what is recorded. A line the wrapped application logger
   * already recorded is not recorded again.
   */
  pinoHooks(hooks?: PinoHooks): PinoHooks & Required<Pick<PinoHooks, 'logMethod' | 'streamWrite'>> {
    this.libraries.add('pino');

    return pinoHooks(this.recorder, hooks);
  }

  /**
   * A winston transport recording every line winston emits, including those
   * logged on winston directly rather than through Nest's `Logger`:
   *
   * ```typescript
   * WinstonModule.forRootAsync({
   *   inject: [NestLensLogger],
   *   useFactory: (nestLens: NestLensLogger) => ({
   *     transports: [new winston.transports.Console(), nestLens.winstonTransport()],
   *   }),
   * });
   * ```
   *
   * Needs `winston`, as the application has it.
   */
  winstonTransport(options?: WinstonTransportOptions): NestLensWinstonTransport {
    const transport = winstonTransport(this.recorder, options);
    this.libraries.add('winston');

    return transport;
  }

  /**
   * Wraps the logger the application installed, so its Logs tab fills with
   * no line of setup.
   *
   * `init()` runs inside `listen()`, so by now the usual `main.ts` has called
   * `app.useLogger()`. Not `onApplicationBootstrap`: the dashboard listener
   * switches the application logger off for a moment in that phase, and a
   * hook running inside that moment would find nothing to wrap. Nest's own
   * console logger is left alone; see `ApplicationLogger`.
   *
   * With `bufferLogs`, Nest holds every startup line until after this — to
   * the end of `init()` on NestJS 12, to `listen()` before it — so they are
   * printed through the wrapper and recorded. Without it, module
   * initialisation and route mapping reached the application's logger only.
   * A standalone `createApplicationContext()` initialises before it returns,
   * so a logger installed on it arrives too late; `wrap()` is for that.
   */
  onModuleInit(): void {
    this.initialised = true;
    if (!this.config.enabled) return;

    const current = applicationLogger();
    if (current.kind !== 'installed') return;

    const { logger } = current;
    if (logger instanceof NestLensLogger) return;

    const existing = bridgeOf(logger);
    if (existing) {
      if (existing.owner instanceof NestLensLogger && existing.owner !== this) {
        waitingForLogger.push(this);
      }
      return;
    }

    this.autoWrap(logger);
  }

  private autoWrap(logger: LoggerService): void {
    const bridge = this.wrap(logger);
    installApplicationLogger(bridge);
    this.autoWrapped = { target: logger, bridge };
  }

  /**
   * Hands the application its own logger back, if the wrapper is still
   * installed, and to the next NestLens of this process waiting for it.
   */
  onModuleDestroy(): void {
    const waiting = waitingForLogger.indexOf(this);
    if (waiting >= 0) waitingForLogger.splice(waiting, 1);

    const wrapped = this.autoWrapped;
    if (!wrapped) return;

    this.autoWrapped = undefined;
    if (installedLogger() !== wrapped.bridge) return;

    installApplicationLogger(wrapped.target);
    waitingForLogger.shift()?.autoWrap(wrapped.target);
  }

  watcherStatus(): WatcherStatus {
    if (!this.config.enabled) return switchedOff(watcherDocs('watchers/log'));

    const installed = watcherDocs('watchers/log#using-nestlens-logger');
    const ownLogger = watcherDocs('watchers/log#keep-your-own-logger');
    const current = applicationLogger();
    const appLogger = installedLogger(current);

    if (appLogger === this) {
      return {
        state: 'recording',
        reason: 'Installed as the application logger.',
        docs: installed,
      };
    }

    const bridge = bridgeOf(appLogger);
    if (bridge?.owner === this) {
      return {
        state: 'recording',
        reason: `Recording the application logger, ${nameOf(bridge.target)}, which still prints every line.`,
        docs: ownLogger,
      };
    }

    if (this.libraries.size > 0) {
      const libraries = [...this.libraries];
      return {
        state: 'recording',
        reason: `Recording what ${libraries.join(' and ')} logs, through ${libraries.map((library) => THROUGH[library]).join(' and ')}.`,
        docs: ownLogger,
      };
    }

    if (this.called) {
      return {
        state: 'recording',
        reason:
          "Recording the calls made to it directly. It is not the application logger, so Nest's own logs and every new Logger() do not reach it.",
        docs: installed,
      };
    }

    if (bridge?.owner instanceof NestLensLogger && waitingForLogger.includes(this)) {
      return {
        state: 'waiting',
        reason: `Another NestLens application in this process records the application logger, ${nameOf(bridge.target)}, which every Logger call in the process reaches; this one takes it over when that one closes.`,
        docs: ownLogger,
      };
    }

    switch (current.kind) {
      case 'none':
        return {
          state: 'waiting',
          reason:
            'The application logger is switched off (logger: false), so nothing reaches NestLens: app.useLogger(app.get(NestLensLogger)) installs one that prints and records.',
          docs: installed,
        };
      case 'nest':
        return {
          state: 'waiting',
          reason:
            "The application logs through Nest's own console logger, which NestLens does not replace on its own: app.useLogger(app.get(NestLensLogger)) prints the same lines and records them.",
          docs: installed,
        };
      case 'testing':
        return {
          state: 'waiting',
          reason:
            "The application logger is @nestjs/testing's, which prints only errors, so NestLens does not wrap it: app.useLogger(app.get(NestLensLogger)) records in a test.",
          docs: installed,
        };
      case 'installed':
        return {
          state: 'waiting',
          reason: this.initialised
            ? `The application logger, ${nameOf(current.logger)}, was installed after the application initialised, which is when NestLens wraps it: ${WRAP_FIX} records through it.`
            : `The application logger, ${nameOf(current.logger)}, is wrapped when the application initialises.`,
          docs: ownLogger,
        };
    }
  }

  verbose(message: string, context?: string): void;
  verbose(message: string, ...optionalParams: unknown[]): void;
  verbose(message: string, ...optionalParams: unknown[]): void {
    super.verbose(message, ...optionalParams);
    this.collectLog('verbose', message, optionalParams);
  }

  debug(message: string, context?: string): void;
  debug(message: string, ...optionalParams: unknown[]): void;
  debug(message: string, ...optionalParams: unknown[]): void {
    super.debug(message, ...optionalParams);
    this.collectLog('debug', message, optionalParams);
  }

  log(message: string, context?: string): void;
  log(message: string, ...optionalParams: unknown[]): void;
  log(message: string, ...optionalParams: unknown[]): void {
    super.log(message, ...optionalParams);
    this.collectLog('log', message, optionalParams);
  }

  warn(message: string, context?: string): void;
  warn(message: string, ...optionalParams: unknown[]): void;
  warn(message: string, ...optionalParams: unknown[]): void {
    super.warn(message, ...optionalParams);
    this.collectLog('warn', message, optionalParams);
  }

  error(message: string, stackOrContext?: string): void;
  error(message: string, stack?: string, context?: string): void;
  error(message: string, ...optionalParams: unknown[]): void;
  error(message: string, ...optionalParams: unknown[]): void {
    super.error(message, ...optionalParams);
    this.collectLog('error', message, optionalParams);
  }

  fatal(message: string, context?: string): void;
  fatal(message: string, ...optionalParams: unknown[]): void;
  fatal(message: string, ...optionalParams: unknown[]): void {
    const fatal = (ConsoleLogger.prototype as Partial<Pick<ConsoleLogger, 'fatal'>>).fatal;
    if (fatal) {
      fatal.call(this, message, ...optionalParams);
      this.collectLog('fatal', message, optionalParams);
      return;
    }

    // NestJS 9's ConsoleLogger has no `fatal`, nor a level of that name to
    // enable: the line is printed as an error, so the error level decides.
    super.error(message, ...optionalParams);
    this.collectLog('fatal', message, optionalParams, 'error');
  }

  /** What was printed is what is recorded: a level the application switched off is neither. */
  private collectLog(
    level: LogLevelName,
    message: unknown,
    optionalParams: unknown[],
    printedAs: LogLevelName = level,
  ): void {
    this.called = true;
    if (!this.isLevelEnabled(printedAs)) return;

    this.recorder.recordNestCall(level, message, optionalParams);
  }
}
