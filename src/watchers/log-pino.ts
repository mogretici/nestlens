import { format } from 'node:util';
import { LogEntry } from '../types';
import {
  LogLevelName,
  LogRecorder,
  captureMetadata,
  recordedFurtherUp,
  toMessageString,
} from './log-recorder';

/** pino's `hooks.logMethod`, typed without pino, which NestLens does not depend on. */
export type PinoLogMethod = (
  this: unknown,
  args: unknown[],
  method: (...args: unknown[]) => void,
  level: number,
) => void;

/** The part of pino's `hooks` option NestLens adds to. */
export interface PinoHooks {
  logMethod?: PinoLogMethod;
  streamWrite?: (line: string) => string;
}

/** pino's numbers, onto Nest's names: 10 trace, 20 debug, 30 info, 40 warn, 50 error, 60 fatal. */
const levelOf = (level: number): LogLevelName => {
  if (level < 20) return 'verbose';
  if (level < 30) return 'debug';
  if (level < 40) return 'log';
  if (level < 50) return 'warn';
  if (level < 60) return 'error';
  return 'fatal';
};

const PLACEHOLDER = /%[sdifjoO%]/g;

/**
 * The message as pino prints it: `info('Order %s placed', id)`.
 *
 * pino reads as many arguments as the message has placeholders and leaves the
 * rest out, where `util.format` would append them, and prints `%o` and `%O`
 * as JSON, which is `util.format`'s `%j`.
 */
const formatMessage = (template: string, values: unknown[]): string => {
  if (values.length === 0) return template;

  const placeholders = (template.match(PLACEHOLDER) ?? []).filter((p) => p !== '%%').length;
  if (placeholders === 0) return template;

  try {
    return format(template.replace(/%[oO]/g, '%j'), ...values.slice(0, placeholders));
  } catch {
    return template;
  }
};

const isRecord = (value: unknown): value is Record<string, unknown> =>
  typeof value === 'object' && value !== null;

/**
 * One call, in pino's argument order: an optional merging object or error,
 * then the message and the values it interpolates.
 *
 * nestjs-pino puts a Nest context in the merging object as `context`, which is
 * recorded as the entry's context; the rest of the object is its metadata.
 */
const toPayload = (args: unknown[], level: LogLevelName): LogEntry['payload'] => {
  const [first, ...rest] = args;
  const merging = first instanceof Error ? { err: first } : isRecord(first) ? first : undefined;
  const [template, ...values] = merging ? rest : args;

  const { context, err, msg, ...fields } = merging ?? {};
  const error = err instanceof Error ? err : undefined;
  const message =
    typeof template === 'string'
      ? formatMessage(template, values)
      : typeof msg === 'string'
        ? msg
        : template === undefined
          ? (error?.message ?? '')
          : toMessageString(template);

  return {
    level,
    message,
    context: typeof context === 'string' ? context : undefined,
    stack: error?.stack,
    metadata: Object.keys(fields).length > 0 ? captureMetadata(fields) : undefined,
  };
};

/**
 * `hooks.logMethod` for pino: hands each call to pino, or to the
 * application's own `logMethod` first, and records the arguments pino
 * received. pino calls it only for a level that is enabled, so what is
 * recorded is what is written.
 */
export const pinoHooks = (
  recorder: LogRecorder,
  hooks: PinoHooks = {},
): PinoHooks & { logMethod: PinoLogMethod } => {
  const next = hooks.logMethod;

  return {
    ...hooks,
    logMethod(this: unknown, args, method, level) {
      const recorded = recordedFurtherUp() ? undefined : levelOf(level);

      const write = function (this: unknown, ...written: unknown[]): void {
        Reflect.apply(method, this, written);
        if (recorded && recorder.accepts(recorded)) recorder.record(toPayload(written, recorded));
      };

      if (next) {
        next.call(this, args, write, level);
      } else {
        Reflect.apply(write, this, args);
      }
    },
  };
};
