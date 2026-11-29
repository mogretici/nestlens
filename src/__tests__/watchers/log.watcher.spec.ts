/**
 * NestLensLogger (LogWatcher) Tests
 *
 * Tests for the logger that extends ConsoleLogger and collects log entries.
 * Follows AAA (Arrange-Act-Assert) pattern.
 */
import { describe, it, expect, beforeEach, beforeAll, afterAll, afterEach, vi } from 'vitest';
import { ConsoleLogger, Logger } from '@nestjs/common';
import { InternalLogger } from '../../core/internal-logger';
import type { Mocked } from 'vitest';
import { Test, TestingModule } from '@nestjs/testing';
import { CollectorService } from '../../core/collector.service';
import { NESTLENS_CONFIG, NestLensConfig } from '../../nestlens.config';
import { NestLensLogger } from '../../watchers/log.watcher';
import { itWithFatal } from '../support/nest-major';

describe('NestLensLogger', () => {
  let logger: NestLensLogger;
  let mockCollector: Mocked<CollectorService>;
  let mockConfig: NestLensConfig;

  // Suppress console output during tests
  let originalConsole: {
    log: typeof console.log;
    warn: typeof console.warn;
    error: typeof console.error;
    debug: typeof console.debug;
    verbose: typeof console.log;
  };

  beforeAll(() => {
    originalConsole = {
      log: console.log,
      warn: console.warn,
      error: console.error,
      debug: console.debug,
      verbose: console.log,
    };
    console.log = vi.fn();
    console.warn = vi.fn();
    console.error = vi.fn();
    console.debug = vi.fn();
  });

  afterAll(() => {
    console.log = originalConsole.log;
    console.warn = originalConsole.warn;
    console.error = originalConsole.error;
    console.debug = originalConsole.debug;
  });

  const createLogger = async (config: NestLensConfig): Promise<NestLensLogger> => {
    const module: TestingModule = await Test.createTestingModule({
      providers: [
        NestLensLogger,
        { provide: CollectorService, useValue: mockCollector },
        { provide: NESTLENS_CONFIG, useValue: config },
      ],
    }).compile();

    return module.get<NestLensLogger>(NestLensLogger);
  };

  beforeEach(() => {
    mockCollector = {
      collect: vi.fn(),
      collectImmediate: vi.fn(),
    } as unknown as Mocked<CollectorService>;

    mockConfig = {
      enabled: true,
      watchers: {
        log: { enabled: true, minLevel: 'log' },
      },
    };
  });

  // ============================================================================
  // Config Handling
  // ============================================================================

  describe('Config Handling', () => {
    it('should be enabled when log watcher config is true', async () => {
      // Arrange
      mockConfig.watchers = { log: true };
      logger = await createLogger(mockConfig);

      // Act
      logger.log('Test message');

      // Assert
      expect(mockCollector.collect).toHaveBeenCalled();
    });

    it('should be disabled when log watcher config is false', async () => {
      // Arrange
      mockConfig.watchers = { log: false };
      logger = await createLogger(mockConfig);

      // Act
      logger.log('Test message');

      // Assert
      expect(mockCollector.collect).not.toHaveBeenCalled();
    });

    it('should be enabled by default when watchers config is undefined', async () => {
      // Arrange
      mockConfig.watchers = undefined;
      logger = await createLogger(mockConfig);

      // Act
      logger.log('Test message');

      // Assert
      expect(mockCollector.collect).toHaveBeenCalled();
    });

    it('should use default minLevel of "log" when not specified', async () => {
      // Arrange
      mockConfig.watchers = { log: true };
      logger = await createLogger(mockConfig);

      // Act - debug should be filtered out (lower priority than log)
      logger.debug('Debug message');
      logger.log('Log message');

      // Assert
      expect(mockCollector.collect).toHaveBeenCalledTimes(1);
      expect(mockCollector.collect).toHaveBeenCalledWith(
        'log',
        expect.objectContaining({ level: 'log' }),
      );
    });
  });

  // ============================================================================
  // Log Levels
  // ============================================================================

  describe('Log Levels', () => {
    beforeEach(async () => {
      mockConfig.watchers = { log: { enabled: true, minLevel: 'debug' } };
      logger = await createLogger(mockConfig);
    });

    it('should filter verbose logs when minLevel is debug', async () => {
      // Arrange & Act - verbose has priority 0, debug has priority 1
      logger.verbose('Verbose message', 'TestContext');

      // Assert - verbose is below debug level, so it should be filtered
      expect(mockCollector.collect).not.toHaveBeenCalled();
    });

    it('should collect debug logs', async () => {
      // Arrange & Act
      logger.debug('Debug message', 'TestContext');

      // Assert
      expect(mockCollector.collect).toHaveBeenCalledWith(
        'log',
        expect.objectContaining({
          level: 'debug',
          message: 'Debug message',
          context: 'TestContext',
        }),
      );
    });

    it('should collect log level logs', async () => {
      // Arrange & Act
      logger.log('Log message', 'TestContext');

      // Assert
      expect(mockCollector.collect).toHaveBeenCalledWith(
        'log',
        expect.objectContaining({
          level: 'log',
          message: 'Log message',
          context: 'TestContext',
        }),
      );
    });

    it('should collect warn logs', async () => {
      // Arrange & Act
      logger.warn('Warning message', 'TestContext');

      // Assert
      expect(mockCollector.collect).toHaveBeenCalledWith(
        'log',
        expect.objectContaining({
          level: 'warn',
          message: 'Warning message',
          context: 'TestContext',
        }),
      );
    });

    it('should collect error logs', async () => {
      // Arrange & Act
      logger.error('Error message', 'TestContext');

      // Assert
      expect(mockCollector.collect).toHaveBeenCalledWith(
        'log',
        expect.objectContaining({
          level: 'error',
          message: 'Error message',
        }),
      );
    });
  });

  // ============================================================================
  // Minimum Level Filtering
  // ============================================================================

  describe('Minimum Level Filtering', () => {
    it('should filter logs below minimum level (log)', async () => {
      // Arrange
      mockConfig.watchers = { log: { enabled: true, minLevel: 'log' } };
      logger = await createLogger(mockConfig);

      // Act
      logger.verbose('Verbose - should be filtered');
      logger.debug('Debug - should be filtered');
      logger.log('Log - should be collected');
      logger.warn('Warn - should be collected');
      logger.error('Error - should be collected');

      // Assert
      expect(mockCollector.collect).toHaveBeenCalledTimes(3);
      expect(mockCollector.collect).toHaveBeenCalledWith(
        'log',
        expect.objectContaining({ level: 'log' }),
      );
      expect(mockCollector.collect).toHaveBeenCalledWith(
        'log',
        expect.objectContaining({ level: 'warn' }),
      );
      expect(mockCollector.collect).toHaveBeenCalledWith(
        'log',
        expect.objectContaining({ level: 'error' }),
      );
    });

    it('should filter logs below minimum level (warn)', async () => {
      // Arrange
      mockConfig.watchers = { log: { enabled: true, minLevel: 'warn' } };
      logger = await createLogger(mockConfig);

      // Act
      logger.log('Log - should be filtered');
      logger.warn('Warn - should be collected');
      logger.error('Error - should be collected');

      // Assert
      expect(mockCollector.collect).toHaveBeenCalledTimes(2);
    });

    it('should only collect errors when minLevel is error', async () => {
      // Arrange
      mockConfig.watchers = { log: { enabled: true, minLevel: 'error' } };
      logger = await createLogger(mockConfig);

      // Act
      logger.log('Log - should be filtered');
      logger.warn('Warn - should be filtered');
      logger.error('Error - should be collected');

      // Assert
      expect(mockCollector.collect).toHaveBeenCalledTimes(1);
      expect(mockCollector.collect).toHaveBeenCalledWith(
        'log',
        expect.objectContaining({ level: 'error' }),
      );
    });

    it('should collect all logs from debug and above when minLevel is debug', async () => {
      // Arrange
      mockConfig.watchers = { log: { enabled: true, minLevel: 'debug' } };
      logger = await createLogger(mockConfig);

      // Act
      logger.verbose('Verbose'); // filtered (priority 0 < 1)
      logger.debug('Debug');
      logger.log('Log');
      logger.warn('Warn');
      logger.error('Error');

      // Assert - 4 logs collected (debug, log, warn, error), verbose filtered
      expect(mockCollector.collect).toHaveBeenCalledTimes(4);
    });

    itWithFatal('records a fatal line, the level Nest 10 added', async () => {
      logger = await createLogger(mockConfig);

      logger.fatal('Out of memory', 'Main');

      expect(mockCollector.collect).toHaveBeenCalledWith(
        'log',
        expect.objectContaining({ level: 'fatal', message: 'Out of memory', context: 'Main' }),
      );
    });

    describe('on NestJS 9, whose ConsoleLogger has no fatal', () => {
      const fatalOf = Object.getOwnPropertyDescriptor(ConsoleLogger.prototype, 'fatal');

      /** ConsoleLogger as Nest 9 ships it: no `fatal`, and no `fatal` level to enable. */
      const asNest9 = (instance: NestLensLogger): void => {
        delete (ConsoleLogger.prototype as Partial<ConsoleLogger>).fatal;
        // Nest 9's `isLevelEnabled`: the level is one of those set.
        const { options } = instance as unknown as { options: { logLevels?: string[] } };
        vi.spyOn(instance, 'isLevelEnabled').mockImplementation(
          (level) =>
            level !== 'fatal' &&
            (options.logLevels ?? ['log', 'error', 'warn', 'debug', 'verbose']).includes(level),
        );
      };

      afterEach(() => {
        vi.restoreAllMocks();
        if (fatalOf) Object.defineProperty(ConsoleLogger.prototype, 'fatal', fatalOf);
      });

      it('prints a fatal line as an error and records it', async () => {
        logger = await createLogger(mockConfig);
        asNest9(logger);
        const error = vi.spyOn(ConsoleLogger.prototype, 'error');

        expect(() => logger.fatal('Out of memory', 'Main')).not.toThrow();

        expect(error).toHaveBeenCalledWith('Out of memory', 'Main');
        expect(mockCollector.collect).toHaveBeenCalledWith(
          'log',
          expect.objectContaining({ level: 'fatal', message: 'Out of memory', context: 'Main' }),
        );
      });

      it('records nothing when errors are switched off, as nothing was printed', async () => {
        logger = await createLogger(mockConfig);
        asNest9(logger);
        logger.setLogLevels(['log']);

        logger.fatal('Out of memory');

        expect(mockCollector.collect).not.toHaveBeenCalled();
      });
    });

    it('records nothing at a level the application switched off, as nothing was printed', async () => {
      // `app.useLogger(['warn', 'error'])` sets these on the installed logger.
      logger = await createLogger(mockConfig);
      logger.setLogLevels(['warn', 'error']);

      logger.log('Hidden');
      logger.warn('Shown');

      expect(mockCollector.collect).toHaveBeenCalledTimes(1);
      expect(mockCollector.collect).toHaveBeenCalledWith(
        'log',
        expect.objectContaining({ level: 'warn', message: 'Shown' }),
      );
    });
  });

  // ============================================================================
  // Internal Log Filtering
  // ============================================================================

  describe('Internal Log Filtering', () => {
    beforeEach(async () => {
      logger = await createLogger(mockConfig);
    });

    afterEach(() => {
      vi.restoreAllMocks();
    });

    it("skips NestLens's own lines, told apart by the call they come from", async () => {
      vi.spyOn(Logger.prototype, 'log').mockImplementation((message: unknown, ...rest) =>
        logger.log(String(message), ...rest),
      );

      new InternalLogger('PruningService').log('Pruning started');

      expect(mockCollector.collect).not.toHaveBeenCalled();
    });

    // An application's own classes are named like these; the context says nothing
    // about whose line it is.
    it.each(['MetricsCollector', 'Collector', 'CollectorService', 'NestLensBridge'])(
      'records an application line with the context %s',
      async (context) => {
        logger.log('Flushed 12 series', context);

        expect(mockCollector.collect).toHaveBeenCalledWith(
          'log',
          expect.objectContaining({ message: 'Flushed 12 series', context }),
        );
      },
    );

    it('should collect logs with regular contexts', async () => {
      // Arrange & Act
      logger.log('Application message', 'AppController');

      // Assert
      expect(mockCollector.collect).toHaveBeenCalledWith(
        'log',
        expect.objectContaining({
          context: 'AppController',
        }),
      );
    });
  });

  // ============================================================================
  // Context Extraction
  // ============================================================================

  describe('Context Extraction', () => {
    beforeEach(async () => {
      logger = await createLogger(mockConfig);
    });

    it('should extract context from last string parameter', async () => {
      // Arrange & Act
      logger.log('Test message', 'MyContext');

      // Assert
      expect(mockCollector.collect).toHaveBeenCalledWith(
        'log',
        expect.objectContaining({
          message: 'Test message',
          context: 'MyContext',
        }),
      );
    });

    it('should handle logs without context', async () => {
      // Arrange & Act
      logger.log('Test message');

      // Assert
      expect(mockCollector.collect).toHaveBeenCalledWith(
        'log',
        expect.objectContaining({
          message: 'Test message',
          context: undefined,
        }),
      );
    });

    it('should not extract non-string last parameter as context', async () => {
      // Arrange & Act
      logger.log('Test message', { data: 'object' } as any);

      // Assert
      expect(mockCollector.collect).toHaveBeenCalledWith(
        'log',
        expect.objectContaining({
          message: 'Test message',
          context: undefined,
        }),
      );
    });
  });

  // ============================================================================
  // Metadata
  // ============================================================================

  /**
   * `LogEntry.metadata` was typed, documented and given a tab in the
   * dashboard, and nothing ever wrote it: the object in
   * `logger.log('Order placed', { orderId: 7 }, 'OrderService')` was printed by
   * the console logger and dropped by this one.
   */
  describe('Metadata', () => {
    beforeEach(async () => {
      logger = await createLogger(mockConfig);
    });

    it('records the object passed after the message', async () => {
      logger.log('Order placed', { orderId: 7 }, 'OrderService');

      expect(mockCollector.collect).toHaveBeenCalledWith(
        'log',
        expect.objectContaining({
          message: 'Order placed',
          context: 'OrderService',
          metadata: { orderId: 7 },
        }),
      );
    });

    it('records it on an error, beside the stack and the context', async () => {
      logger.error('Payment failed', { orderId: 7 }, 'PaymentService');

      expect(mockCollector.collect).toHaveBeenCalledWith(
        'log',
        expect.objectContaining({
          level: 'error',
          context: 'PaymentService',
          metadata: { orderId: 7 },
        }),
      );
    });

    it('records it at every level', async () => {
      mockConfig.watchers = { log: { enabled: true, minLevel: 'verbose' } };
      logger = await createLogger(mockConfig);

      logger.verbose('v', { n: 1 });
      logger.debug('d', { n: 2 });
      logger.warn('w', { n: 3 });

      const recorded = mockCollector.collect.mock.calls.map(
        ([, payload]) => (payload as { metadata?: unknown }).metadata,
      );
      expect(recorded).toEqual([{ n: 1 }, { n: 2 }, { n: 3 }]);
    });

    it('records nothing when no plain object was passed', async () => {
      logger.log('Plain', 'Ctx');
      logger.log('Several', { a: 1 }, { b: 2 }, 'Ctx');
      logger.log('An array', [1, 2] as unknown as string);
      logger.error('Failed', new Error('boom') as unknown as string);

      for (const [, payload] of mockCollector.collect.mock.calls) {
        expect((payload as { metadata?: unknown }).metadata).toBeUndefined();
      }
      expect(mockCollector.collect).toHaveBeenCalledTimes(4);
    });

    it('records a large object by its size, not whole', async () => {
      logger.log('Big', { blob: 'x'.repeat(100_000) });

      const [, payload] = mockCollector.collect.mock.calls[0];
      expect((payload as { metadata?: unknown }).metadata).toEqual({
        _truncated: true,
        _size: expect.any(Number),
      });
    });
  });

  // ============================================================================
  // Error Parameters
  // ============================================================================

  describe('Error Parameters', () => {
    beforeEach(async () => {
      logger = await createLogger(mockConfig);
    });

    it('should extract stack trace from error logs', async () => {
      // Arrange
      const stack = 'Error: Test\n    at test.ts:10\n    at Object.<anonymous>';

      // Act
      logger.error('Error occurred', stack, 'TestContext');

      // Assert
      expect(mockCollector.collect).toHaveBeenCalledWith(
        'log',
        expect.objectContaining({
          level: 'error',
          message: 'Error occurred',
          stack: stack,
          context: 'TestContext',
        }),
      );
    });

    it('should detect stack trace from single parameter', async () => {
      // Arrange
      const stack = 'Error: Test\n    at test.ts:10';

      // Act
      logger.error('Error occurred', stack);

      // Assert
      expect(mockCollector.collect).toHaveBeenCalledWith(
        'log',
        expect.objectContaining({
          stack: stack,
          context: undefined,
        }),
      );
    });

    it('should treat single non-stack string as context', async () => {
      // Arrange & Act
      logger.error('Error occurred', 'ErrorContext');

      // Assert
      expect(mockCollector.collect).toHaveBeenCalledWith(
        'log',
        expect.objectContaining({
          stack: undefined,
          context: 'ErrorContext',
        }),
      );
    });

    it('should handle error with no additional parameters', async () => {
      // Arrange & Act
      logger.error('Simple error');

      // Assert
      expect(mockCollector.collect).toHaveBeenCalledWith(
        'log',
        expect.objectContaining({
          level: 'error',
          message: 'Simple error',
          stack: undefined,
          context: undefined,
        }),
      );
    });
  });

  // ============================================================================
  // Message Formatting
  // ============================================================================

  describe('Message Formatting', () => {
    beforeEach(async () => {
      logger = await createLogger(mockConfig);
    });

    it('should pass string messages as-is', async () => {
      // Arrange & Act
      logger.log('Simple string message');

      // Assert
      expect(mockCollector.collect).toHaveBeenCalledWith(
        'log',
        expect.objectContaining({
          message: 'Simple string message',
        }),
      );
    });

    /**
     * The printed form, not the JSON one: `JSON.stringify` threw out of the
     * application's own log call on a circular value or a bigint, and the
     * recorded text is now the text the console logger writes.
     */
    it('should record object messages as they are printed', async () => {
      // Arrange & Act
      logger.log({ key: 'value', nested: { data: 123 } } as any);

      // Assert
      expect(mockCollector.collect).toHaveBeenCalledWith(
        'log',
        expect.objectContaining({
          message: "{ key: 'value', nested: { data: 123 } }",
        }),
      );
    });

    it('should record array messages as they are printed', async () => {
      // Arrange & Act
      logger.log([1, 2, 3] as any);

      // Assert
      expect(mockCollector.collect).toHaveBeenCalledWith(
        'log',
        expect.objectContaining({
          message: '[ 1, 2, 3 ]',
        }),
      );
    });
  });

  // ============================================================================
  // ConsoleLogger Integration
  // ============================================================================

  describe('ConsoleLogger Integration', () => {
    it('should extend ConsoleLogger class', async () => {
      // Arrange & Act
      logger = await createLogger(mockConfig);

      // Assert - logger should be an instance of ConsoleLogger (the parent class)
      const { ConsoleLogger } = await import('@nestjs/common');
      expect(logger).toBeInstanceOf(ConsoleLogger);
    });

    it('should work when disabled without collecting', async () => {
      // Arrange
      mockConfig.watchers = { log: false };
      logger = await createLogger(mockConfig);

      // Act
      logger.log('Test message');

      // Assert - collector should not be called when disabled
      expect(mockCollector.collect).not.toHaveBeenCalled();
    });
  });
});
