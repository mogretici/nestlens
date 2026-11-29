import { createRequire } from 'node:module';
import { Writable } from 'node:stream';
import { LogEntry } from '../types';
import {
  LogLevelName,
  LogRecorder,
  captureMetadata,
  recordedFurtherUp,
  toMessageString,
} from './log-recorder';

/** A winston log line: its fields, and the level winston keeps uncoloured under `Symbol.for('level')`. */
export type WinstonInfo = Record<string | symbol, unknown>;

/**
 * winston's `TransportStream`, typed without winston, which NestLens does not
 * depend on. Every member it has beyond a stream is optional, so this is one
 * wherever winston asks for a transport.
 */
export interface NestLensWinstonTransport extends Writable {
  level?: string;
  silent?: boolean;
  handleExceptions?: boolean;
  handleRejections?: boolean;
  log(info: WinstonInfo, next: () => void): void;
}

export interface WinstonTransportOptions {
  /** The most verbose level this transport records; the logger's own level by default. */
  level?: string;
}

type TransportStreamClass = new (options?: WinstonTransportOptions) => Writable;

/** npm's levels, which winston uses by default, and syslog's, onto Nest's. */
const LEVELS: Readonly<Record<string, LogLevelName>> = {
  emerg: 'fatal',
  alert: 'fatal',
  crit: 'fatal',
  fatal: 'fatal',
  error: 'error',
  warning: 'warn',
  warn: 'warn',
  notice: 'log',
  info: 'log',
  http: 'log',
  verbose: 'verbose',
  debug: 'debug',
  silly: 'verbose',
};

const LEVEL = Symbol.for('level');

const levelOf = (info: WinstonInfo): LogLevelName => {
  const level = info[LEVEL] ?? info.level;

  return (typeof level === 'string' && LEVELS[level]) || 'log';
};

/**
 * One line as winston emitted it. nest-winston puts a Nest context in
 * `context` and a stack in `stack`, as an array; whatever else the line
 * carries is its metadata.
 */
const toPayload = (info: WinstonInfo, level: LogLevelName): LogEntry['payload'] => {
  const { message, context, stack, error } = info;
  const thrown = error instanceof Error ? error : undefined;
  const stackText = Array.isArray(stack)
    ? stack.find((line): line is string => typeof line === 'string')
    : typeof stack === 'string'
      ? stack
      : thrown?.stack;

  const fields: Record<string, unknown> = {};
  for (const key of Object.keys(info)) {
    if (key === 'level' || key === 'message' || key === 'context' || key === 'stack') continue;
    if (key === 'error' && thrown) continue;
    fields[key] = info[key];
  }

  return {
    level,
    message: toMessageString(message ?? ''),
    context: typeof context === 'string' ? context : undefined,
    stack: stackText,
    metadata: Object.keys(fields).length > 0 ? captureMetadata(fields) : undefined,
  };
};

/**
 * `winston-transport`, the base winston documents for a transport of one's
 * own, resolved from winston rather than from NestLens. It is winston's
 * dependency, not the application's, so under a layout that keeps each
 * package to its own dependencies — pnpm's, Yarn's Plug'n'Play — only
 * winston can reach it; and from there it is the copy winston's own
 * transports extend. Loaded on first use, so an application without winston
 * never loads either.
 */
const loadTransportStream = (): TransportStreamClass =>
  createRequire(require.resolve('winston'))('winston-transport') as TransportStreamClass;

/**
 * A winston transport that records every line the logger hands it. winston
 * hands a transport only the levels it emits, so what is recorded is what
 * the other transports wrote.
 */
export const winstonTransport = (
  recorder: LogRecorder,
  options: WinstonTransportOptions = {},
): NestLensWinstonTransport => {
  const TransportStream = loadTransportStream();

  class NestLensTransport extends TransportStream {
    log(info: WinstonInfo, next: () => void): void {
      if (!recordedFurtherUp()) {
        const level = levelOf(info);
        if (recorder.accepts(level)) recorder.record(toPayload(info, level));
      }

      this.emit('logged', info);
      next();
    }
  }

  return new NestLensTransport(options);
};
