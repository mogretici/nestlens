import { inspect } from 'node:util';
import { CollectorService } from '../core/collector.service';
import { LogWatcherConfig } from '../nestlens.config';
import { LogEntry } from '../types';
import { nestLensIsSpeaking } from '../core/internal-logger';
import { capturePayload } from './capture-payload';

export type LogLevelName = LogEntry['payload']['level'];

/** The same bound an event payload has. */
const METADATA_MAX_BYTES = 64 * 1024;

/** Nest's order, which pino's and winston's levels are mapped onto. */
export const LOG_LEVEL_PRIORITY: Readonly<Record<LogLevelName, number>> = {
  verbose: 0,
  debug: 1,
  log: 2,
  warn: 3,
  error: 4,
  fatal: 5,
};

export const isPlainObject = (value: unknown): value is Record<string, unknown> => {
  if (typeof value !== 'object' || value === null) return false;

  const prototype = Object.getPrototypeOf(value);
  return prototype === Object.prototype || prototype === null;
};

/**
 * How many logging calls NestLens is forwarding on this call stack.
 *
 * The application's logger wrapped by `wrap()` may be nestjs-pino, whose pino
 * carries the hooks `pinoHooks()` returned, or nest-winston, whose winston
 * carries the transport. Both would record the line the wrapper already did.
 * Every library NestLens hooks into calls its hooks and transports inside the
 * logging call, so a counter on the stack is enough to say "already recorded".
 */
let forwarding = 0;

export const forwardRecorded = <T>(work: () => T): T => {
  forwarding += 1;
  try {
    return work();
  } finally {
    forwarding -= 1;
  }
};

/** Whether a wrapper further up this call stack records the line. */
export const recordedFurtherUp = (): boolean => forwarding > 0;

/**
 * What an object logged as a message is recorded as.
 *
 * This ran `JSON.stringify` on it, inside the application's own logging
 * call, and threw straight back out of it:
 *
 * ```text
 * logger.log(order)          TypeError: Converting circular structure to JSON
 * logger.log({ total: 9n })  TypeError: Do not know how to serialize a BigInt
 * ```
 *
 * An entity with a relation pointing back at its parent, and a bigint column
 * — both ordinary, both printed without complaint by the logger NestLens
 * replaces. A watcher must not be able to throw where the thing it watches
 * would not have.
 *
 * `inspect` is what the console logger itself uses, so the recorded text is
 * the text that was printed, and it is bounded on every axis a payload can
 * grow along.
 */
export const toMessageString = (message: unknown): string => {
  if (typeof message === 'string') {
    return message;
  }

  try {
    return inspect(message, {
      depth: 3,
      breakLength: Infinity,
      maxArrayLength: 100,
      maxStringLength: 1_000,
    });
  } catch {
    // A custom inspector of the application's own that throws.
    return '[unrecordable]';
  }
};

/** A plain object the application attached to a line, bounded as an event payload is. */
export const captureMetadata = (value: Record<string, unknown>): Record<string, unknown> =>
  capturePayload(value, METADATA_MAX_BYTES) as Record<string, unknown>;

/**
 * The object passed after the message, as in
 * `logger.log('Order placed', { orderId: 7 }, 'OrderService')`.
 *
 * The console logger prints it, and this one used to drop it. One plain
 * object is recorded; several, or values that are not plain objects, are
 * printed as before and not recorded, so `metadata` always has one shape.
 */
const extractMetadata = (optionalParams: unknown[]): Record<string, unknown> | undefined => {
  const objects = optionalParams.filter(isPlainObject);
  if (objects.length !== 1) return undefined;

  return captureMetadata(objects[0]);
};

const extractContext = (optionalParams: unknown[]): string | undefined => {
  const lastParam = optionalParams[optionalParams.length - 1];

  return typeof lastParam === 'string' ? lastParam : undefined;
};

const extractErrorParams = (optionalParams: unknown[]): { context?: string; stack?: string } => {
  if (optionalParams.length === 1) {
    const param = optionalParams[0];
    if (typeof param === 'string') {
      // Could be stack or context
      if (param.includes('\n') || param.includes('at ')) {
        return { stack: param };
      }
      return { context: param };
    }
  }

  if (optionalParams.length >= 2) {
    return {
      stack: typeof optionalParams[0] === 'string' ? optionalParams[0] : undefined,
      context: typeof optionalParams[1] === 'string' ? optionalParams[1] : undefined,
    };
  }

  return {};
};

/**
 * Turns a logging call into a log entry, once, for every way NestLens hears
 * one: `NestLensLogger` itself, the application's logger it wraps, pino's
 * hooks and winston's transport.
 */
export class LogRecorder {
  private readonly minLevelPriority: number;

  constructor(
    private readonly collector: CollectorService,
    private readonly config: LogWatcherConfig,
  ) {
    this.minLevelPriority = LOG_LEVEL_PRIORITY[config.minLevel ?? 'log'];
  }

  get enabled(): boolean {
    return this.config.enabled !== false;
  }

  /** Whether a line at `level` is recorded at all, before anything about it is read. */
  accepts(level: LogLevelName): boolean {
    return this.enabled && LOG_LEVEL_PRIORITY[level] >= this.minLevelPriority;
  }

  /**
   * A call in Nest's `LoggerService` convention: the context last, and for
   * `error` the stack before it.
   */
  recordNestCall(level: LogLevelName, message: unknown, optionalParams: unknown[]): void {
    if (!this.accepts(level)) return;

    const { context, stack } =
      level === 'error'
        ? extractErrorParams(optionalParams)
        : { context: extractContext(optionalParams), stack: undefined };

    this.record({
      level,
      message: toMessageString(message),
      context,
      stack,
      metadata: extractMetadata(optionalParams),
    });
  }

  record(payload: LogEntry['payload']): void {
    if (!this.accepts(payload.level) || nestLensIsSpeaking()) return;

    // Lines that name NestLens, which the documentation promises are skipped.
    const { context } = payload;
    if (context?.includes('NestLens') || context?.includes('Collector')) return;

    void this.collector.collect('log', payload);
  }
}
