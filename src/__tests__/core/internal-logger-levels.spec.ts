/**
 * Every level NestLens can log at is told apart as NestLens's own.
 *
 * `InternalLogger` marks its calls so the log watcher prints them and never
 * records them. It overrode five levels, and Nest's `Logger` has six since
 * NestJS 10: `fatal` went straight to `Logger.fatal`, unmarked, and NestLens's
 * own fatal line would have been recorded as the application's. Each level
 * `Logger` has must be overridden, so a level Nest adds later fails here.
 */
import { afterEach, describe, it, expect, vi } from 'vitest';
import { Logger } from '@nestjs/common';
import { InternalLogger, nestLensIsSpeaking } from '../../core/internal-logger';

const LEVELS = ['log', 'error', 'warn', 'debug', 'verbose', 'fatal'] as const;

afterEach(() => {
  vi.restoreAllMocks();
});

describe('InternalLogger', () => {
  it("overrides every level Nest's Logger has", () => {
    // Every method of Logger's prototype prints at a level, except these.
    const NOT_LEVELS = new Set(['constructor', 'registerLocalInstanceRef']);
    const loggerLevels = Object.getOwnPropertyNames(Logger.prototype).filter((name) => {
      const descriptor = Object.getOwnPropertyDescriptor(Logger.prototype, name);
      return typeof descriptor?.value === 'function' && !NOT_LEVELS.has(name);
    });
    const overridden = Object.getOwnPropertyNames(InternalLogger.prototype);

    expect(loggerLevels).toEqual(expect.arrayContaining([...LEVELS]));
    expect(loggerLevels.filter((level) => !overridden.includes(level))).toEqual([]);
  });

  it.each(LEVELS)('marks a %s line as its own while Nest prints it', (level) => {
    let marked: boolean | undefined;
    vi.spyOn(Logger.prototype, level).mockImplementation(() => {
      marked = nestLensIsSpeaking();
    });

    new InternalLogger('NestLensTest')[level]('a line');

    expect(marked).toBe(true);
    expect(nestLensIsSpeaking()).toBe(false);
  });
});
