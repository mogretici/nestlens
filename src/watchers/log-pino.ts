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
 * A line longer than this is not parsed: its fields are not recorded.
 *
 * Metadata is kept to 64 KB anyway, and a line many times that is a payload
 * someone logged whole; parsing it on every call would cost the application
 * more than the entry is worth.
 */
const MAX_PARSED_LINE = 256 * 1024;

/** What pino wrote, parsed: `undefined` for a line too long or not JSON. */
const parseLine = (line: string): Record<string, unknown> | undefined => {
  if (line.length > MAX_PARSED_LINE) return undefined;
  try {
    const parsed: unknown = JSON.parse(line);
    return isRecord(parsed) ? parsed : undefined;
  } catch {
    return undefined;
  }
};

/**
 * One call, in pino's argument order: an optional merging object or error,
 * then the message and the values it interpolates.
 *
 * The message, level and context come from the arguments. Every field — the
 * metadata, the context, the error's stack — comes from the line pino wrote,
 * `written`, which pino's `redact` and `serializers` have already been through:
 * read from the arguments, a path the application redacts was stored as it
 * was logged. Only the merging object's own keys are read from the line, so
 * pino's `time`, `pid` and `hostname` and a child's bindings stay out, as they
 * always have. Without a line to read, no field is recorded.
 *
 * nestjs-pino puts a Nest context in the merging object as `context`, which is
 * recorded as the entry's context; the rest of the object is its metadata.
 */
const toPayload = (
  args: unknown[],
  level: LogLevelName,
  written: Record<string, unknown> | undefined,
): LogEntry['payload'] => {
  const [first, ...rest] = args;
  const merging = first instanceof Error ? { err: first } : isRecord(first) ? first : undefined;
  const [template, ...values] = merging ? rest : args;

  const { msg, err } = merging ?? {};
  const error = err instanceof Error ? err : undefined;
  const message =
    typeof template === 'string'
      ? formatMessage(template, values)
      : typeof msg === 'string'
        ? msg
        : template === undefined
          ? (error?.message ?? '')
          : toMessageString(template);

  const fields: Record<string, unknown> = {};
  for (const key of Object.keys(merging ?? {})) {
    if (key === 'context' || key === 'err' || key === 'msg') continue;
    if (written && Object.prototype.hasOwnProperty.call(written, key)) fields[key] = written[key];
  }
  const context = written?.context;
  const writtenError = written?.err;
  const stack = isRecord(writtenError) ? writtenError.stack : undefined;

  return {
    level,
    message,
    context: typeof context === 'string' ? context : undefined,
    stack: typeof stack === 'string' ? stack : undefined,
    metadata: Object.keys(fields).length > 0 ? captureMetadata(fields) : undefined,
  };
};

/** A call pino is writing, waiting for the line it writes. */
interface PendingLine {
  args: unknown[];
  level: LogLevelName;
  written?: Record<string, unknown>;
  /** Whether the line has been read, or there is nothing in it to read. */
  seen: boolean;
}

/**
 * pino's `hooks.logMethod` and `hooks.streamWrite`, together.
 *
 * `logMethod` hands each call to pino, or to the application's own
 * `logMethod` first, and decides whether it is recorded; pino calls it only
 * for a level that is enabled, so what is recorded is what is written.
 * `streamWrite`, which pino calls inside that same call with the finished
 * line, after the application's own `streamWrite`, is where its fields are
 * read: past `redact` and `serializers`.
 */
export const pinoHooks = (
  recorder: LogRecorder,
  hooks: PinoHooks = {},
): PinoHooks & {
  logMethod: PinoLogMethod;
  streamWrite: (line: string) => string;
} => {
  const next = hooks.logMethod;
  const nextStreamWrite = hooks.streamWrite;
  let pending: PendingLine | undefined;

  return {
    ...hooks,
    logMethod(this: unknown, args, method, level) {
      const recorded = recordedFurtherUp() ? undefined : levelOf(level);

      const write = function (this: unknown, ...written: unknown[]): void {
        if (!recorded || !recorder.accepts(recorded)) {
          Reflect.apply(method, this, written);
          return;
        }

        const outer = pending;
        // Without a merging object or an error there is no field to read: no parse.
        const first = written[0];
        const seen = !(first instanceof Error || isRecord(first));
        const call: PendingLine = { args: written, level: recorded, seen };
        pending = call;
        try {
          Reflect.apply(method, this, written);
        } finally {
          pending = outer;
        }
        recorder.record(toPayload(call.args, call.level, call.written));
      };

      if (next) {
        next.call(this, args, write, level);
      } else {
        Reflect.apply(write, this, args);
      }
    },
    streamWrite(line: string): string {
      const out = nextStreamWrite ? nextStreamWrite(line) : line;
      const call = pending;
      if (call && !call.seen) {
        call.seen = true;
        call.written = parseLine(out);
      }
      return out;
    },
  };
};
