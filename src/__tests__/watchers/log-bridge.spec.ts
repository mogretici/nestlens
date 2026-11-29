/**
 * `NestLensLogger.wrap(logger)`: the application keeps its logger, and NestLens
 * records what reaches it.
 *
 * Nest keeps one application logger, so installing `NestLensLogger` used to
 * replace pino or winston, and keeping them left the Logs tab empty. The
 * logger `wrap` returns hands every call to the application's own logger
 * exactly as it was made — the same arguments, the same receiver, the same
 * return value, the same exception — and records the call once.
 *
 * Following AAA (Arrange-Act-Assert).
 */
import { describe, it, expect, vi } from 'vitest';
import { ConsoleLogger, Logger, LoggerService, LogLevel } from '@nestjs/common';
import { InternalLogger } from '../../core/internal-logger';
import { CollectorService } from '../../core/collector.service';
import { LogWatcherConfig, NestLensConfig } from '../../nestlens.config';
import { LogEntry } from '../../types';
import { NestLensLogger } from '../../watchers/log.watcher';

type Payload = LogEntry['payload'];

const build = (
  log: boolean | LogWatcherConfig = { minLevel: 'verbose' },
): { lens: NestLensLogger; recorded: Payload[] } => {
  const recorded: Payload[] = [];
  const collector = {
    collect: async (_type: string, payload: Payload) => void recorded.push(payload),
  } as unknown as CollectorService;

  const lens = new NestLensLogger(collector, { watchers: { log } } as NestLensConfig);

  return { lens, recorded };
};

/** A logger of the application's own, with a method Nest's interface does not have. */
class AppLogger implements LoggerService {
  readonly calls: { method: string; args: unknown[]; self: unknown }[] = [];
  context = 'unset';

  log(...args: unknown[]): string {
    this.calls.push({ method: 'log', args, self: this });
    return 'printed';
  }

  error(...args: unknown[]): void {
    this.calls.push({ method: 'error', args, self: this });
  }

  warn(...args: unknown[]): void {
    this.calls.push({ method: 'warn', args, self: this });
  }

  debug(...args: unknown[]): void {
    this.calls.push({ method: 'debug', args, self: this });
  }

  verbose(...args: unknown[]): void {
    this.calls.push({ method: 'verbose', args, self: this });
  }

  fatal(...args: unknown[]): void {
    this.calls.push({ method: 'fatal', args, self: this });
  }

  setContext(context: string): void {
    this.context = context;
  }
}

/** A ConsoleLogger that prints nowhere, so its level settings can be read. */
class QuietConsoleLogger extends ConsoleLogger {
  readonly printed: string[] = [];

  protected printMessages(messages: unknown[], _context?: string, level?: LogLevel): void {
    this.printed.push(`${level}:${String(messages[0])}`);
  }
}

describe('NestLensLogger.wrap', () => {
  describe('forwarding', () => {
    it('hands every level to the application logger with its arguments, receiver and result', () => {
      // Arrange
      const { lens } = build();
      const app = new AppLogger();
      const wrapped = lens.wrap(app);
      const metadata = { orderId: 7 };

      // Act
      const result = wrapped.log('Order placed', metadata, 'OrderService');
      wrapped.error('Payment failed', 'Error: boom\n    at pay', 'Billing');
      wrapped.warn('Slow', 'Db');
      wrapped.debug('Cache miss', 'Cache');
      wrapped.verbose('Tick', 'Clock');
      wrapped.fatal('Out of memory', 'Main');

      // Assert
      expect(result).toBe('printed');
      expect(app.calls).toEqual([
        { method: 'log', args: ['Order placed', metadata, 'OrderService'], self: app },
        {
          method: 'error',
          args: ['Payment failed', 'Error: boom\n    at pay', 'Billing'],
          self: app,
        },
        { method: 'warn', args: ['Slow', 'Db'], self: app },
        { method: 'debug', args: ['Cache miss', 'Cache'], self: app },
        { method: 'verbose', args: ['Tick', 'Clock'], self: app },
        { method: 'fatal', args: ['Out of memory', 'Main'], self: app },
      ]);
      expect(app.calls[0].args[1]).toBe(metadata);
    });

    it('records each call once, at its level, with its context, stack and metadata', () => {
      const { lens, recorded } = build();
      const wrapped = lens.wrap(new AppLogger());

      wrapped.log('Order placed', { orderId: 7 }, 'OrderService');
      wrapped.error('Payment failed', 'Error: boom\n    at pay', 'Billing');
      wrapped.fatal('Out of memory', 'Main');

      expect(recorded).toEqual([
        {
          level: 'log',
          message: 'Order placed',
          context: 'OrderService',
          stack: undefined,
          metadata: { orderId: 7 },
        },
        {
          level: 'error',
          message: 'Payment failed',
          context: 'Billing',
          stack: 'Error: boom\n    at pay',
          metadata: undefined,
        },
        {
          level: 'fatal',
          message: 'Out of memory',
          context: 'Main',
          stack: undefined,
          metadata: undefined,
        },
      ]);
    });

    it('leaves a level the application logger does not have missing, as Nest expects', () => {
      // Nest calls `debug?.()`, `verbose?.()` and `fatal?.()`: a wrapper that
      // invented them would record calls the application never printed.
      const { lens, recorded } = build();
      const minimal: LoggerService = { log: vi.fn(), error: vi.fn(), warn: vi.fn() };

      const wrapped = lens.wrap(minimal);

      expect(wrapped.debug).toBeUndefined();
      expect(wrapped.verbose).toBeUndefined();
      expect(wrapped.fatal).toBeUndefined();
      expect(recorded).toEqual([]);
    });

    it('passes every other member through to the application logger', () => {
      const { lens } = build();
      const app = new AppLogger();
      const wrapped = lens.wrap(app);

      wrapped.setContext('Billing');
      const { context } = wrapped;

      expect(app.context).toBe('Billing');
      expect(context).toBe('Billing');
      expect(wrapped).toBeInstanceOf(AppLogger);
      expect(wrapped.constructor).toBe(AppLogger);
    });

    it('throws what the application logger throws, and records nothing for it', () => {
      const { lens, recorded } = build();
      const failure = new Error('disk full');
      const wrapped = lens.wrap<LoggerService>({
        log: () => {
          throw failure;
        },
        error: vi.fn(),
        warn: vi.fn(),
      });

      expect(() => wrapped.log('Order placed')).toThrow(failure);
      expect(recorded).toEqual([]);
    });

    it('does not throw on a message only the application logger can print', () => {
      // The application's logger printed it; recording it must not be what fails.
      const { lens, recorded } = build();
      const app = new AppLogger();
      const hostile = {
        [Symbol.for('nodejs.util.inspect.custom')]: () => {
          throw new Error('no');
        },
      };

      expect(() => lens.wrap(app).log(hostile)).not.toThrow();
      expect(app.calls).toHaveLength(1);
      expect(recorded[0].message).toBe('[unrecordable]');
    });
  });

  describe('levels', () => {
    it('records nothing below minLevel, and still forwards it', () => {
      const { lens, recorded } = build({ minLevel: 'warn' });
      const app = new AppLogger();
      const wrapped = lens.wrap(app);

      wrapped.log('quiet');
      wrapped.warn('loud');

      expect(app.calls.map(({ method }) => method)).toEqual(['log', 'warn']);
      expect(recorded.map(({ message }) => message)).toEqual(['loud']);
    });

    it('records nothing a ConsoleLogger did not print', () => {
      const { lens, recorded } = build();
      const app = new QuietConsoleLogger('App', { logLevels: ['warn', 'error'] });
      const wrapped = lens.wrap(app);

      wrapped.log('hidden');
      wrapped.warn('shown');

      expect(app.printed).toEqual(['warn:shown']);
      expect(recorded.map(({ message }) => message)).toEqual(['shown']);
    });

    it('follows the levels Nest sets through it on a logger that takes them', () => {
      // `app.useLogger(['error'])` calls `setLogLevels` on the installed logger.
      const { lens, recorded } = build();
      const setLogLevels = vi.fn();
      const app = new AppLogger();
      const wrapped = lens.wrap(Object.assign(app, { setLogLevels }));

      wrapped.setLogLevels?.(['error']);
      wrapped.log('hidden');
      wrapped.error('shown');
      wrapped.fatal('worse');

      expect(setLogLevels).toHaveBeenCalledWith(['error']);
      expect(recorded.map(({ message }) => message)).toEqual(['shown', 'worse']);
    });

    it('records nothing, and forwards everything, when the log watcher is off', () => {
      const { lens, recorded } = build(false);
      const app = new AppLogger();

      lens.wrap(app).error('Payment failed');

      expect(app.calls).toHaveLength(1);
      expect(recorded).toEqual([]);
    });

    it("skips NestLens's own lines, and records the application's whatever their context", () => {
      const { lens, recorded } = build();
      const wrapped = lens.wrap(new AppLogger());
      const print = vi
        .spyOn(Logger.prototype, 'log')
        .mockImplementation((message: unknown, ...rest: unknown[]) =>
          wrapped.log(message, ...rest),
        );

      try {
        new InternalLogger('NestLens').log('Dashboard mounted');
      } finally {
        print.mockRestore();
      }
      wrapped.log('Flushed 12 series', 'MetricsCollector');

      expect(recorded.map(({ message }) => message)).toEqual(['Flushed 12 series']);
    });
  });

  describe('recording once', () => {
    it('returns NestLensLogger itself rather than recording its lines twice', () => {
      const { lens } = build();

      expect(lens.wrap(lens)).toBe(lens);
    });

    it('wraps a logger once, however often it is handed over', () => {
      const { lens, recorded } = build();
      const app = new AppLogger();

      const wrapped = lens.wrap(app);
      const again = lens.wrap(wrapped);

      again.log('Order placed');

      expect(lens.wrap(app)).toBe(wrapped);
      expect(again).toBe(wrapped);
      expect(recorded).toHaveLength(1);
      expect(app.calls).toHaveLength(1);
    });

    it("does not wrap another NestLensLogger's wrapper again", () => {
      const first = build();
      const second = build();
      const wrapped = first.lens.wrap(new AppLogger());

      second.lens.wrap(wrapped).log('Order placed');

      expect(first.recorded).toHaveLength(1);
      expect(second.recorded).toHaveLength(0);
    });
  });
});
