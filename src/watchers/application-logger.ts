import { Logger, LoggerService } from '@nestjs/common';

/**
 * Which logger the application's `Logger` calls reach.
 *
 * - `none`: `logger: false` — nothing is printed.
 * - `nest`: Nest's own console logger. With no logger installed — or a bare
 *   `new Logger()` — each `Logger` prints through a console logger of its
 *   own, which is what gives `new Logger(name, { timestamp: true })` its
 *   `+5ms`. Wrapping one shared logger in its place would lose that.
 * - `testing`: the logger `@nestjs/testing` installs, which prints errors and
 *   drops every other level. Wrapped, it would have NestLens record lines
 *   nobody saw, and every test suite of an application on NestLens would
 *   start recording its logs.
 * - `installed`: one logger every `Logger` call goes to, installed with
 *   `app.useLogger()` or the `logger` option.
 *
 * Only `installed` is wrapped without being asked.
 */
export type ApplicationLogger =
  | { kind: 'none' }
  | { kind: 'nest' }
  | { kind: 'testing'; logger: LoggerService }
  | { kind: 'installed'; logger: LoggerService };

/**
 * Read through `localInstance`, the public getter every `Logger` method calls,
 * which has the same shape from NestJS 9 to 12, where the static field behind
 * it is protected. Two `Logger`s answer with the same object exactly when one
 * logger is installed for all of them, and with one each when Nest's per-
 * instance console logger is in use; neither reading creates anything after
 * the first.
 */
const FIRST = new Logger();
const SECOND = new Logger();

/**
 * By name: `@nestjs/testing` is a development dependency of the application,
 * absent where NestLens runs in production, so there is no class to compare
 * with. It has been `TestingLogger` from NestJS 8 to 12.
 */
const isTestingLogger = (logger: LoggerService): boolean =>
  logger.constructor?.name === 'TestingLogger';

export const applicationLogger = (): ApplicationLogger => {
  const first: LoggerService | undefined = FIRST.localInstance;
  if (first === undefined) return { kind: 'none' };
  if (first !== SECOND.localInstance) return { kind: 'nest' };
  if (isTestingLogger(first)) return { kind: 'testing', logger: first };

  return { kind: 'installed', logger: first };
};

/** Installs `logger` for every `Logger` call, as `app.useLogger()` does. */
export const installApplicationLogger = (logger: LoggerService): void => {
  Logger.overrideLogger(logger);
};
