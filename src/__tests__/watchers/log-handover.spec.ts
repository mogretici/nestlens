/**
 * Two NestLens applications in one process, and the one application logger.
 *
 * Nest's `Logger` is process-wide: `app.useLogger()` installs one logger for
 * every `Logger` call in the process. The first NestLens to initialise wraps
 * it; a second finds it wrapped already and leaves it, or every line would be
 * recorded twice. When the first closed it handed the logger back and nothing
 * recorded it any more, though the second was still running. The second now
 * takes it over.
 */
import { afterEach, describe, expect, it } from 'vitest';
import { Logger, LoggerService } from '@nestjs/common';
import { CollectorService } from '../../core/collector.service';
import { NestLensConfig } from '../../nestlens.config';
import { LogEntry } from '../../types';
import { NestLensLogger } from '../../watchers/log.watcher';
import { applicationLogger } from '../../watchers/application-logger';
import { bridgeOf } from '../../watchers/logger-bridge';

class StaticLogger extends Logger {
  static current(): LoggerService | undefined {
    return StaticLogger.staticInstanceRef;
  }
}

/** Nest's own console logger, taken before anything here installs one. */
const NEST_DEFAULT = StaticLogger.current();

afterEach(() => {
  Logger.overrideLogger(NEST_DEFAULT ?? false);
});

class AppLogger implements LoggerService {
  readonly printed: string[] = [];
  log(message: unknown): void {
    this.printed.push(String(message));
  }
  error(message: unknown): void {
    this.printed.push(String(message));
  }
  warn(message: unknown): void {
    this.printed.push(String(message));
  }
}

const lens = (): { lens: NestLensLogger; recorded: string[] } => {
  const recorded: string[] = [];
  const collector = {
    collect: async (_type: string, payload: LogEntry['payload']) =>
      void recorded.push(payload.message),
  } as unknown as CollectorService;
  return { lens: new NestLensLogger(collector, {} as NestLensConfig), recorded };
};

const installed = (): LoggerService | undefined => {
  const current = applicationLogger();
  return current.kind === 'installed' ? current.logger : undefined;
};

describe('the application logger, with two NestLens applications in one process', () => {
  it('is recorded by the second once the first closes, and handed back after both', () => {
    const app = new AppLogger();
    Logger.overrideLogger(app);
    const first = lens();
    const second = lens();

    first.lens.onModuleInit();
    second.lens.onModuleInit();
    new Logger('Orders').log('while both run');

    expect(first.recorded).toEqual(['while both run']);
    expect(second.recorded).toEqual([]);
    expect(second.lens.watcherStatus()).toMatchObject({
      state: 'waiting',
      reason: expect.stringContaining('Another NestLens application'),
    });

    first.lens.onModuleDestroy();
    new Logger('Orders').log('after the first closed');

    expect(second.recorded).toEqual(['after the first closed']);
    expect(bridgeOf(installed())?.owner).toBe(second.lens);
    expect(second.lens.watcherStatus().state).toBe('recording');

    second.lens.onModuleDestroy();

    expect(installed()).toBe(app);
    expect(app.printed).toEqual(['while both run', 'after the first closed']);
  });

  it('is not taken over by one that closed while it waited', () => {
    const app = new AppLogger();
    Logger.overrideLogger(app);
    const first = lens();
    const second = lens();

    first.lens.onModuleInit();
    second.lens.onModuleInit();
    second.lens.onModuleDestroy();
    first.lens.onModuleDestroy();

    expect(installed()).toBe(app);
  });

  it('is left to a logger the application installed after the first closed', () => {
    const app = new AppLogger();
    Logger.overrideLogger(app);
    const first = lens();
    const second = lens();
    first.lens.onModuleInit();
    second.lens.onModuleInit();

    const replacement = new AppLogger();
    Logger.overrideLogger(replacement);
    first.lens.onModuleDestroy();

    expect(installed()).toBe(replacement);
    second.lens.onModuleDestroy();
  });
});
