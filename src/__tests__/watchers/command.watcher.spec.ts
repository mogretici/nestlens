/**
 * CommandWatcher Tests
 *
 * Tests for the command watcher that monitors CQRS command execution.
 * Follows AAA (Arrange-Act-Assert) pattern.
 */
import { describe, it, expect, beforeEach, vi } from 'vitest';
import type { Mock, Mocked } from 'vitest';
import { Test, TestingModule } from '@nestjs/testing';
import { CollectorService } from '../../core/collector.service';
import { NESTLENS_CONFIG, NestLensConfig } from '../../nestlens.config';
import { CommandWatcher, NESTLENS_COMMAND_BUS } from '../../watchers/command.watcher';
import { DataMaskerService } from '../../core/data-masker.service';
import { ENTRY_PAYLOAD_SHAPES } from '../../core/entry-payload-shapes';

describe('CommandWatcher', () => {
  let watcher: CommandWatcher;
  let mockCollector: Mocked<CollectorService>;
  let mockConfig: NestLensConfig;

  const createCommandBus = (
    overrides: Partial<{
      execute: Mock;
    }> = {},
  ) => ({
    execute: vi.fn().mockResolvedValue({ success: true }),
    ...overrides,
  });

  const createWatcher = async (
    config: NestLensConfig,
    commandBus?: ReturnType<typeof createCommandBus>,
  ): Promise<CommandWatcher> => {
    const providers: any[] = [
      CommandWatcher,
      { provide: CollectorService, useValue: mockCollector },
      { provide: NESTLENS_CONFIG, useValue: config },
    ];

    if (commandBus !== undefined) {
      providers.push({ provide: NESTLENS_COMMAND_BUS, useValue: commandBus });
    }

    const module: TestingModule = await Test.createTestingModule({
      providers,
    }).compile();

    return module.get<CommandWatcher>(CommandWatcher);
  };

  beforeEach(() => {
    vi.clearAllMocks();

    mockCollector = {
      collect: vi.fn(),
      collectImmediate: vi.fn(),
    } as unknown as Mocked<CollectorService>;

    mockConfig = {
      enabled: true,
      watchers: {
        command: { enabled: true },
      },
    };
  });

  // ============================================================================
  // Config Handling
  // ============================================================================

  describe('Config Handling', () => {
    it('should be enabled when command watcher config is true', async () => {
      // Arrange
      mockConfig.watchers = { command: true };
      const bus = createCommandBus();
      watcher = await createWatcher(mockConfig, bus);

      // Assert
      expect((watcher as any).config.enabled).toBe(true);
    });

    it('should be disabled when command watcher config is false', async () => {
      // Arrange
      mockConfig.watchers = { command: false };
      const bus = createCommandBus();
      watcher = await createWatcher(mockConfig, bus);

      // Assert
      expect((watcher as any).config.enabled).toBe(false);
    });

    it('should be enabled by default when watchers config is undefined', async () => {
      // Arrange
      mockConfig.watchers = undefined;
      const bus = createCommandBus();
      watcher = await createWatcher(mockConfig, bus);

      // Assert
      expect((watcher as any).config.enabled).toBe(true);
    });

    it('should use object config when provided', async () => {
      // Arrange
      mockConfig.watchers = { command: { enabled: true, capturePayload: false } };
      const bus = createCommandBus();
      watcher = await createWatcher(mockConfig, bus);

      // Assert
      expect((watcher as any).config.capturePayload).toBe(false);
    });
  });

  // ============================================================================
  // Module Initialization
  // ============================================================================

  describe('Module Initialization', () => {
    it('should handle missing command bus gracefully', async () => {
      // Arrange
      watcher = await createWatcher(mockConfig, undefined);

      // Act & Assert - should not throw
      expect(() => watcher.onModuleInit()).not.toThrow();
    });

    it('should setup interceptors when command bus is available', async () => {
      // Arrange
      const bus = createCommandBus();
      watcher = await createWatcher(mockConfig, bus);

      const original = bus.execute;

      // Act
      watcher.onModuleInit();

      // Assert
      expect(bus.execute).not.toBe(original);
      expect(watcher.watcherStatus().state).toBe('recording');
    });

    it('should not setup interceptors when disabled', async () => {
      // Arrange
      mockConfig.watchers = { command: false };
      const bus = createCommandBus();
      watcher = await createWatcher(mockConfig, bus);

      const original = bus.execute;

      // Act
      watcher.onModuleInit();

      // Assert
      expect(bus.execute).toBe(original);
    });

    it('should handle command bus without execute method', async () => {
      // Arrange
      const invalidBus = {};
      watcher = await createWatcher(mockConfig, invalidBus as any);

      // Act & Assert - should not throw
      expect(() => watcher.onModuleInit()).not.toThrow();
    });
  });

  // ============================================================================
  // Command Execution - Success
  // ============================================================================

  describe('Command Execution - Success', () => {
    class CreateUserCommand {
      constructor(
        public readonly name: string,
        public readonly email: string,
      ) {}
    }

    it('records one entry per execution, when it settles, and none before', async () => {
      // An `executing` entry used to be recorded before the command ran, and
      // was never updated: every command was two entries.
      const bus = createCommandBus();
      watcher = await createWatcher(mockConfig, bus);
      watcher.onModuleInit();
      const command = new CreateUserCommand('John', 'john@example.com');

      await bus.execute(command);

      const statuses = mockCollector.collect.mock.calls.map((c) => (c[1] as any).status);
      expect(statuses).toEqual(['completed']);
      expect((mockCollector.collect.mock.calls[0]![1] as any).name).toBe('CreateUserCommand');
    });

    it('should collect completed event', async () => {
      // Arrange
      const bus = createCommandBus({
        execute: vi
          .fn()
          .mockImplementation(() => new Promise((resolve) => setTimeout(() => resolve({}), 10))),
      });
      watcher = await createWatcher(mockConfig, bus);
      watcher.onModuleInit();
      const command = new CreateUserCommand('John', 'john@example.com');

      // Act
      await bus.execute(command);

      // Assert - find the "completed" call specifically
      const completedCall = mockCollector.collect.mock.calls.find(
        (c) => (c[1] as any).status === 'completed',
      );
      expect(completedCall).toBeDefined();
      expect((completedCall![1] as any).name).toBe('CreateUserCommand');
      // Duration is undefined if 0, so check it's a number and >= 0 or undefined
      const duration = (completedCall![1] as any).duration;
      if (duration !== undefined) {
        expect(duration).toBeGreaterThanOrEqual(0);
      }
    });

    it('should capture command payload', async () => {
      // Arrange
      const bus = createCommandBus();
      watcher = await createWatcher(mockConfig, bus);
      watcher.onModuleInit();
      const command = new CreateUserCommand('John', 'john@example.com');

      // Act
      await bus.execute(command);

      // Assert
      const completedCall = mockCollector.collect.mock.calls.find(
        (c) => (c[1] as any).status === 'completed',
      );
      expect((completedCall?.[1] as any).payload).toEqual({
        name: 'John',
        email: 'john@example.com',
      });
    });

    it('should capture command result', async () => {
      // Arrange
      const expectedResult = { userId: 123, created: true };
      const bus = createCommandBus({
        execute: vi.fn().mockResolvedValue(expectedResult),
      });
      watcher = await createWatcher(mockConfig, bus);
      watcher.onModuleInit();

      // Act
      await bus.execute(new CreateUserCommand('Jane', 'jane@example.com'));

      // Assert
      expect(mockCollector.collect).toHaveBeenCalledWith(
        'command',
        expect.objectContaining({
          status: 'completed',
          result: expectedResult,
        }),
      );
    });

    it('should return original result', async () => {
      // Arrange
      const expectedResult = { userId: 456 };
      const bus = createCommandBus({
        execute: vi.fn().mockResolvedValue(expectedResult),
      });
      watcher = await createWatcher(mockConfig, bus);
      watcher.onModuleInit();

      // Act
      const result = await bus.execute(new CreateUserCommand('Test', 'test@example.com'));

      // Assert
      expect(result).toEqual(expectedResult);
    });

    it('should calculate command duration', async () => {
      // Arrange
      const bus = createCommandBus({
        execute: vi
          .fn()
          .mockImplementation(() => new Promise((resolve) => setTimeout(() => resolve({}), 50))),
      });
      watcher = await createWatcher(mockConfig, bus);
      watcher.onModuleInit();

      // Act
      await bus.execute(new CreateUserCommand('Slow', 'slow@example.com'));

      // Assert
      const completedCall = mockCollector.collect.mock.calls.find(
        (c) => (c[1] as any).status === 'completed',
      );
      expect((completedCall?.[1] as any).duration).toBeGreaterThanOrEqual(40);
    });
  });

  // ============================================================================
  // Command Execution - Failure
  // ============================================================================

  describe('Command Execution - Failure', () => {
    class FailingCommand {
      constructor(public readonly data: string) {}
    }

    it('should collect failed event', async () => {
      // Arrange
      const bus = createCommandBus({
        execute: vi.fn().mockRejectedValue(new Error('Command failed')),
      });
      watcher = await createWatcher(mockConfig, bus);
      watcher.onModuleInit();

      // Act & Assert
      await expect(bus.execute(new FailingCommand('test'))).rejects.toThrow('Command failed');

      expect(mockCollector.collect).toHaveBeenCalledWith(
        'command',
        expect.objectContaining({
          name: 'FailingCommand',
          status: 'failed',
          error: 'Command failed',
        }),
      );
    });

    it('should include duration for failed commands', async () => {
      // Arrange
      const bus = createCommandBus({
        execute: vi
          .fn()
          .mockImplementation(
            () => new Promise((_, reject) => setTimeout(() => reject(new Error('Error')), 10)),
          ),
      });
      watcher = await createWatcher(mockConfig, bus);
      watcher.onModuleInit();

      // Act
      try {
        await bus.execute(new FailingCommand('test'));
      } catch {
        // Expected
      }

      // Assert
      const failedCall = mockCollector.collect.mock.calls.find(
        (c) => (c[1] as any).status === 'failed',
      );
      expect(failedCall).toBeDefined();
      // Duration might be undefined if instant failure (0ms), so just check it exists in payload
      expect('duration' in (failedCall![1] as any)).toBe(true);
    });

    it('should re-throw the error', async () => {
      // Arrange
      const bus = createCommandBus({
        execute: vi.fn().mockRejectedValue(new Error('Critical error')),
      });
      watcher = await createWatcher(mockConfig, bus);
      watcher.onModuleInit();

      // Act & Assert
      await expect(bus.execute(new FailingCommand('data'))).rejects.toThrow('Critical error');
    });

    it('should handle non-Error objects', async () => {
      // Arrange
      const bus = createCommandBus({
        execute: vi.fn().mockRejectedValue('String error'),
      });
      watcher = await createWatcher(mockConfig, bus);
      watcher.onModuleInit();

      // Act
      try {
        await bus.execute(new FailingCommand('test'));
      } catch {
        // Expected
      }

      // Assert
      expect(mockCollector.collect).toHaveBeenCalledWith(
        'command',
        expect.objectContaining({
          error: 'String error',
        }),
      );
    });
  });

  // ============================================================================
  // Command Name Extraction
  // ============================================================================

  describe('Command Name Extraction', () => {
    it('should extract class name from command', async () => {
      // Arrange
      class MyCustomCommand {}
      const bus = createCommandBus();
      watcher = await createWatcher(mockConfig, bus);
      watcher.onModuleInit();

      // Act
      await bus.execute(new MyCustomCommand());

      // Assert
      expect(mockCollector.collect).toHaveBeenCalledWith(
        'command',
        expect.objectContaining({
          name: 'MyCustomCommand',
        }),
      );
    });

    it('should handle null command', async () => {
      // Arrange
      const bus = createCommandBus();
      watcher = await createWatcher(mockConfig, bus);
      watcher.onModuleInit();

      // Act
      await bus.execute(null);

      // Assert
      expect(mockCollector.collect).toHaveBeenCalledWith(
        'command',
        expect.objectContaining({
          name: 'UnknownCommand',
        }),
      );
    });

    it('should handle undefined command', async () => {
      // Arrange
      const bus = createCommandBus();
      watcher = await createWatcher(mockConfig, bus);
      watcher.onModuleInit();

      // Act
      await bus.execute(undefined);

      // Assert
      expect(mockCollector.collect).toHaveBeenCalledWith(
        'command',
        expect.objectContaining({
          name: 'UnknownCommand',
        }),
      );
    });

    it('should handle plain object command', async () => {
      // Arrange
      const bus = createCommandBus();
      watcher = await createWatcher(mockConfig, bus);
      watcher.onModuleInit();

      // Act
      await bus.execute({ type: 'CREATE', data: 'test' });

      // Assert
      expect(mockCollector.collect).toHaveBeenCalledWith(
        'command',
        expect.objectContaining({
          name: 'Object',
        }),
      );
    });
  });

  // ============================================================================
  // Metadata Extraction
  // ============================================================================

  describe('Metadata Extraction', () => {
    it('should extract timestamp metadata', async () => {
      // Arrange
      class TimestampedCommand {
        timestamp = Date.now();
      }
      const bus = createCommandBus();
      watcher = await createWatcher(mockConfig, bus);
      watcher.onModuleInit();

      // Act
      await bus.execute(new TimestampedCommand());

      // Assert
      expect(mockCollector.collect).toHaveBeenCalledWith(
        'command',
        expect.objectContaining({
          metadata: expect.objectContaining({
            timestamp: expect.any(Number),
          }),
        }),
      );
    });

    it('should extract userId metadata', async () => {
      // Arrange
      class UserCommand {
        userId = 123;
      }
      const bus = createCommandBus();
      watcher = await createWatcher(mockConfig, bus);
      watcher.onModuleInit();

      // Act
      await bus.execute(new UserCommand());

      // Assert
      expect(mockCollector.collect).toHaveBeenCalledWith(
        'command',
        expect.objectContaining({
          metadata: expect.objectContaining({
            userId: 123,
          }),
        }),
      );
    });

    it('should extract correlationId metadata', async () => {
      // Arrange
      class CorrelatedCommand {
        correlationId = 'abc-123';
      }
      const bus = createCommandBus();
      watcher = await createWatcher(mockConfig, bus);
      watcher.onModuleInit();

      // Act
      await bus.execute(new CorrelatedCommand());

      // Assert
      expect(mockCollector.collect).toHaveBeenCalledWith(
        'command',
        expect.objectContaining({
          metadata: expect.objectContaining({
            correlationId: 'abc-123',
          }),
        }),
      );
    });

    it('should extract version metadata', async () => {
      // Arrange
      class VersionedCommand {
        version = 'v2';
      }
      const bus = createCommandBus();
      watcher = await createWatcher(mockConfig, bus);
      watcher.onModuleInit();

      // Act
      await bus.execute(new VersionedCommand());

      // Assert
      expect(mockCollector.collect).toHaveBeenCalledWith(
        'command',
        expect.objectContaining({
          metadata: expect.objectContaining({
            version: 'v2',
          }),
        }),
      );
    });

    it('should return undefined for command without metadata', async () => {
      // Arrange
      class SimpleCommand {}
      const bus = createCommandBus();
      watcher = await createWatcher(mockConfig, bus);
      watcher.onModuleInit();

      // Act
      await bus.execute(new SimpleCommand());

      // Assert
      const call = mockCollector.collect.mock.calls.find(
        (c) => (c[1] as any).status === 'completed',
      );
      expect((call?.[1] as any).metadata).toBeUndefined();
    });
  });

  // ============================================================================
  // Payload Capture Config
  // ============================================================================

  describe('Payload Capture Config', () => {
    it('should not capture payload when capturePayload is false', async () => {
      // Arrange
      mockConfig.watchers = { command: { enabled: true, capturePayload: false } };
      class DataCommand {
        data = 'sensitive';
      }
      const bus = createCommandBus();
      watcher = await createWatcher(mockConfig, bus);
      watcher.onModuleInit();

      // Act
      await bus.execute(new DataCommand());

      // Assert
      const call = mockCollector.collect.mock.calls.find(
        (c) => (c[1] as any).status === 'completed',
      );
      expect((call?.[1] as any).payload).toBeUndefined();
    });

    /**
     * `metadata` is copied out of the message, so it is the payload: with the
     * payload switched off, the user a command names was still recorded
     * under `metadata.userId` (measured on CekuApp, 0.21.0).
     */
    it.each([
      ['capturePayload is false', { capturePayload: false }],
      ['maxPayloadSize is zero', { maxPayloadSize: 0 }],
    ])('records no metadata when %s', async (_name, settings) => {
      // Arrange
      mockConfig.watchers = { command: { enabled: true, ...settings } };
      class FollowUserCommand {
        userId = 'user-8f3a';
        correlationId = 'corr-1';
        timestamp = 1764460800000;
        version = 2;
      }
      const bus = createCommandBus();
      watcher = await createWatcher(mockConfig, bus);
      watcher.onModuleInit();

      // Act
      await bus.execute(new FollowUserCommand());

      // Assert
      const [, payload] = mockCollector.collect.mock.calls[0] ?? [];
      expect((payload as any).metadata).toBeUndefined();
      expect(JSON.stringify(mockCollector.collect.mock.calls)).not.toContain('user-8f3a');
    });

    it('masks the metadata by the terms that mask the payload', async () => {
      // Arrange
      class FollowUserCommand {
        userId = 'user-8f3a';
        correlationId = 'corr-1';
      }
      const bus = createCommandBus();
      watcher = await createWatcher(mockConfig, bus);
      watcher.onModuleInit();
      const masker = new DataMaskerService({ sensitiveParams: ['userId'] });

      // Act
      await bus.execute(new FollowUserCommand());
      const [, recorded] = mockCollector.collect.mock.calls[0] ?? [];
      const stored = masker.maskPayload(recorded, ENTRY_PAYLOAD_SHAPES.command) as any;

      // Assert
      expect(stored.metadata).toEqual({ userId: '***REDACTED***', correlationId: 'corr-1' });
      expect(stored.payload.userId).toBe('***REDACTED***');
      expect(JSON.stringify(stored)).not.toContain('user-8f3a');
    });

    /**
     * `capturePayload: false` turned the message off and left what its handler
     * returned on: a raw user id in `result` (CekuApp, on the 0.21.1
     * pre-release). The result follows the payload unless `captureResult`
     * says otherwise.
     */
    it.each([
      [{ capturePayload: false }, undefined],
      [{ capturePayload: false, captureResult: true }, 'user-8f3a'],
      [{ capturePayload: true, captureResult: false }, undefined],
      [{}, 'user-8f3a'],
    ])('with %o records the result as %s', async (settings, expected) => {
      // Arrange
      mockConfig.watchers = { command: { enabled: true, ...settings } };
      const bus = createCommandBus({ execute: vi.fn().mockResolvedValue('user-8f3a') });
      watcher = await createWatcher(mockConfig, bus);
      watcher.onModuleInit();

      // Act
      await bus.execute({});

      // Assert
      const [, payload] = mockCollector.collect.mock.calls[0] ?? [];
      expect((payload as any).result).toBe(expected);
    });

    it.each([
      [{ capturePayload: false }, ['payload', 'result']],
      [{ capturePayload: false, captureResult: true }, ['payload']],
      [{ capturePayload: true, captureResult: false }, ['result']],
    ])('with %o names what was kept out, and the option', async (settings, fields) => {
      // Arrange
      mockConfig.watchers = { command: { enabled: true, ...settings } };
      const bus = createCommandBus({ execute: vi.fn().mockResolvedValue('user-8f3a') });
      watcher = await createWatcher(mockConfig, bus);
      watcher.onModuleInit();

      // Act
      await bus.execute({});

      // Assert
      const [, payload] = mockCollector.collect.mock.calls[0] ?? [];
      const options = {
        payload: 'watchers.command.capturePayload',
        result: 'watchers.command.captureResult',
      } as const;
      expect((payload as any).notCaptured).toEqual(
        fields.map((field) => ({ field, option: options[field as keyof typeof options] })),
      );
    });

    it('lists nothing with the defaults', async () => {
      // Arrange
      const bus = createCommandBus({ execute: vi.fn().mockResolvedValue('user-8f3a') });
      watcher = await createWatcher(mockConfig, bus);
      watcher.onModuleInit();

      // Act
      await bus.execute({});

      // Assert
      const [, payload] = mockCollector.collect.mock.calls[0] ?? [];
      expect(payload).not.toHaveProperty('notCaptured');
    });

    it('does not name the result of a command that failed, which has none', async () => {
      // Arrange
      mockConfig.watchers = { command: { enabled: true, captureResult: false } };
      const bus = createCommandBus({ execute: vi.fn().mockRejectedValue(new Error('no')) });
      watcher = await createWatcher(mockConfig, bus);
      watcher.onModuleInit();

      // Act
      await bus.execute({}).catch(() => undefined);

      // Assert
      const [, payload] = mockCollector.collect.mock.calls[0] ?? [];
      expect((payload as any).status).toBe('failed');
      expect(payload).not.toHaveProperty('notCaptured');
    });

    it('records only the size of a result with maxPayloadSize: 0', async () => {
      // Arrange
      mockConfig.watchers = { command: { enabled: true, maxPayloadSize: 0 } };
      const bus = createCommandBus({ execute: vi.fn().mockResolvedValue({ userId: 'user-8f3a' }) });
      watcher = await createWatcher(mockConfig, bus);
      watcher.onModuleInit();

      // Act
      await bus.execute({});

      // Assert
      const [, payload] = mockCollector.collect.mock.calls[0] ?? [];
      expect((payload as any).result).toEqual({ _truncated: true, _size: expect.any(Number) });
    });

    it('masks the result by the payload terms', async () => {
      // Arrange
      const bus = createCommandBus({ execute: vi.fn().mockResolvedValue({ userId: 'user-8f3a' }) });
      watcher = await createWatcher(mockConfig, bus);
      watcher.onModuleInit();
      const masker = new DataMaskerService({ sensitiveParams: ['userId'] });

      // Act
      await bus.execute({});
      const [, recorded] = mockCollector.collect.mock.calls[0] ?? [];
      const stored = masker.maskPayload(recorded, ENTRY_PAYLOAD_SHAPES.command) as any;

      // Assert
      expect(stored.result).toEqual({ userId: '***REDACTED***' });
    });

    it('should not capture result when captureResult is false', async () => {
      // Arrange
      mockConfig.watchers = { command: { enabled: true, captureResult: false } };
      const bus = createCommandBus({
        execute: vi.fn().mockResolvedValue({ sensitive: 'data' }),
      });
      watcher = await createWatcher(mockConfig, bus);
      watcher.onModuleInit();

      // Act
      await bus.execute({});

      // Assert
      const call = mockCollector.collect.mock.calls.find(
        (c) => (c[1] as any).status === 'completed',
      );
      expect((call?.[1] as any).result).toBeUndefined();
    });

    /**
     * `maxPayloadSize: 0` means "never store command payloads". `||` read the
     * zero as absent and applied the 64KB default instead.
     */
    it('captures no payload when maxPayloadSize is zero', async () => {
      // Arrange
      mockConfig.watchers = { command: { enabled: true, maxPayloadSize: 0 } };
      class SensitiveCommand {
        cardNumber = '4111111111111111';
      }
      const bus = createCommandBus();
      watcher = await createWatcher(mockConfig, bus);
      watcher.onModuleInit();

      // Act
      await bus.execute(new SensitiveCommand());

      // Assert
      expect(JSON.stringify(mockCollector.collect.mock.calls)).not.toContain('4111111111111111');
    });

    it('should truncate large payload', async () => {
      // Arrange
      mockConfig.watchers = { command: { enabled: true, maxPayloadSize: 100 } };
      class LargeCommand {
        data = 'x'.repeat(1000);
      }
      const bus = createCommandBus();
      watcher = await createWatcher(mockConfig, bus);
      watcher.onModuleInit();

      // Act
      await bus.execute(new LargeCommand());

      // Assert
      const call = mockCollector.collect.mock.calls.find(
        (c) => (c[1] as any).status === 'completed',
      );
      expect((call?.[1] as any).payload).toEqual({
        _truncated: true,
        _size: expect.any(Number),
      });
    });

    it('keeps a payload that points back at itself', async () => {
      // Arrange
      class CircularCommand {
        self: any;
        constructor() {
          this.self = this;
        }
      }
      const bus = createCommandBus();
      watcher = await createWatcher(mockConfig, bus);
      watcher.onModuleInit();

      // Act
      await bus.execute(new CircularCommand());

      // Assert
      const call = mockCollector.collect.mock.calls.find(
        (c) => (c[1] as any).status === 'completed',
      );
      const payload = (call?.[1] as any).payload as Record<string, unknown>;
      expect(payload.self).toBe(payload);
    });
  });

  // ============================================================================
  // Handler Extraction
  // ============================================================================

  describe('Handler Extraction', () => {
    it('should extract handler from command if available', async () => {
      // Arrange
      class HandlerCommand {
        handler = 'CreateUserHandler';
      }
      const bus = createCommandBus();
      watcher = await createWatcher(mockConfig, bus);
      watcher.onModuleInit();

      // Act
      await bus.execute(new HandlerCommand());

      // Assert
      expect(mockCollector.collect).toHaveBeenCalledWith(
        'command',
        expect.objectContaining({
          handler: 'CreateUserHandler',
        }),
      );
    });

    it('should return undefined for missing handler', async () => {
      // Arrange
      class NoHandlerCommand {}
      const bus = createCommandBus();
      watcher = await createWatcher(mockConfig, bus);
      watcher.onModuleInit();

      // Act
      await bus.execute(new NoHandlerCommand());

      // Assert
      const call = mockCollector.collect.mock.calls[0];
      expect((call[1] as any).handler).toBeUndefined();
    });
  });

  // ============================================================================
  // Command Tracking
  // ============================================================================

  describe('Command Tracking', () => {
    it('records a command once it settles, and nothing while it runs', async () => {
      // One entry per execution: the `executing` entry recorded before the
      // command ran was never updated, and doubled the volume.
      let resolveExecute: (value?: unknown) => void;
      const bus = createCommandBus({
        execute: vi.fn().mockImplementation(
          () =>
            new Promise((resolve) => {
              resolveExecute = resolve;
            }),
        ),
      });
      watcher = await createWatcher(mockConfig, bus);
      watcher.onModuleInit();

      const executePromise = bus.execute({});

      expect(mockCollector.collect).not.toHaveBeenCalled();

      resolveExecute!();
      await executePromise;

      expect(mockCollector.collect).toHaveBeenCalledWith(
        'command',
        expect.objectContaining({ status: 'completed' }),
      );
    });

    it('reports one that failed, and lets the failure through', async () => {
      const bus = createCommandBus({
        execute: vi.fn().mockRejectedValue(new Error('Failed')),
      });
      watcher = await createWatcher(mockConfig, bus);
      watcher.onModuleInit();

      await expect(bus.execute({})).rejects.toThrow('Failed');

      expect(mockCollector.collect).toHaveBeenCalledWith(
        'command',
        expect.objectContaining({ status: 'failed', error: 'Failed' }),
      );
    });

    it('measures how long it took', async () => {
      const bus = createCommandBus({
        execute: vi
          .fn()
          .mockImplementation(() => new Promise((resolve) => setTimeout(resolve, 12))),
      });
      watcher = await createWatcher(mockConfig, bus);
      watcher.onModuleInit();

      await bus.execute({});

      const completed = (mockCollector.collect as Mock).mock.calls.find(
        ([, payload]) => (payload as { status?: string }).status === 'completed',
      );
      expect((completed?.[1] as { duration: number }).duration).toBeGreaterThanOrEqual(10);
    });
  });
});
