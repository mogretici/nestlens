/**
 * ExceptionWatcher Tests
 *
 * Tests for the exception filter that catches and collects exceptions.
 * Follows AAA (Arrange-Act-Assert) pattern.
 */
import { describe, it, expect, beforeEach, vi } from 'vitest';
import type { Mock, Mocked } from 'vitest';
import { ArgumentsHost, HttpException } from '@nestjs/common';
import { Test, TestingModule } from '@nestjs/testing';
import { HttpAdapterHost } from '@nestjs/core';
import { Response } from 'express';
import createError from 'http-errors';
import { CollectorService } from '../../core/collector.service';
import { NESTLENS_CONFIG, NestLensConfig } from '../../nestlens.config';
import { NestLensRequest } from '../../types';
import { ExceptionWatcher } from '../../watchers/exception.watcher';
import { RpcException, TcpContext } from '@nestjs/microservices';
import { WsException } from '@nestjs/websockets';
import { Observable, lastValueFrom } from 'rxjs';

describe('ExceptionWatcher', () => {
  let watcher: ExceptionWatcher;
  let mockCollector: Mocked<CollectorService>;
  let mockResponse: Mocked<Response>;
  let mockConfig: NestLensConfig;

  const createMockRequest = (overrides: Partial<NestLensRequest> = {}): NestLensRequest =>
    ({
      method: 'POST',
      url: '/api/users',
      originalUrl: '/api/users',
      path: '/api/users',
      body: { name: 'Test User' },
      nestlensRequestId: 'req-123',
      ...overrides,
    }) as NestLensRequest;

  const createMockResponse = (): Mocked<Response> => {
    const res = {
      status: vi.fn().mockReturnThis(),
      json: vi.fn().mockReturnThis(),
      end: vi.fn().mockReturnThis(),
      headersSent: false,
    };
    return res as unknown as Mocked<Response>;
  };

  const createMockHost = (
    request: NestLensRequest,
    response: Response,
    type: string = 'http',
  ): ArgumentsHost =>
    ({
      switchToHttp: () => ({
        getRequest: () => request,
        getResponse: () => response,
      }),
      // Nest's own filter reads the response positionally, and the watcher
      // hands the exception to it rather than writing a reply of its own. A
      // fake that answers `switchToHttp` and nothing else is not the interface
      // it claims to be.
      getArgByIndex: (index: number) => (index === 0 ? request : response),
      getArgs: () => [request, response],
      getType: () => type,
    }) as unknown as ArgumentsHost;

  const createWatcher = async (config: NestLensConfig): Promise<ExceptionWatcher> => {
    const module: TestingModule = await Test.createTestingModule({
      providers: [
        ExceptionWatcher,
        { provide: CollectorService, useValue: mockCollector },
        { provide: NESTLENS_CONFIG, useValue: config },
        {
          provide: HttpAdapterHost,
          useValue: {
            httpAdapter: {
              // Mirror ExpressAdapter: the watcher hands the exception to
              // Nest's own filter, which asks whether the response has already
              // been written before writing to it.
              reply: (res: Response, body: unknown, status: number) =>
                res.status(status).json(body),
              isHeadersSent: (res: { headersSent?: boolean }) => res.headersSent === true,
              end: (res: { end?: () => void }) => res.end?.(),
            },
          },
        },
      ],
    }).compile();

    return module.get<ExceptionWatcher>(ExceptionWatcher);
  };

  beforeEach(() => {
    mockCollector = {
      collect: vi.fn(),
      collectImmediate: vi.fn(),
    } as unknown as Mocked<CollectorService>;

    mockResponse = createMockResponse();

    mockConfig = {
      enabled: true,
      path: '/__nestlens',
      watchers: {
        exception: { enabled: true },
      },
    };
  });

  // ============================================================================
  // Config Handling
  // ============================================================================

  describe('Config Handling', () => {
    it('should be enabled when exception watcher config is true', async () => {
      // Arrange
      mockConfig.watchers = { exception: true };
      watcher = await createWatcher(mockConfig);
      const request = createMockRequest();
      const host = createMockHost(request, mockResponse);
      const error = new Error('Test error');

      // Act
      watcher.catch(error, host);

      // Assert
      expect(mockCollector.collectImmediate).toHaveBeenCalled();
    });

    it('should be disabled when exception watcher config is false', async () => {
      // Arrange
      mockConfig.watchers = { exception: false };
      watcher = await createWatcher(mockConfig);
      const request = createMockRequest();
      const host = createMockHost(request, mockResponse);
      const error = new Error('Test error');

      // Act
      watcher.catch(error, host);

      // Assert
      expect(mockCollector.collectImmediate).not.toHaveBeenCalled();
      expect(mockResponse.status).toHaveBeenCalledWith(500);
    });

    it('should be enabled by default when watchers config is undefined', async () => {
      // Arrange
      mockConfig.watchers = undefined;
      watcher = await createWatcher(mockConfig);
      const request = createMockRequest();
      const host = createMockHost(request, mockResponse);
      const error = new Error('Test error');

      // Act
      watcher.catch(error, host);

      // Assert
      expect(mockCollector.collectImmediate).toHaveBeenCalled();
    });

    it('should handle object config with enabled property', async () => {
      // Arrange
      mockConfig.watchers = {
        exception: { enabled: true, ignoreExceptions: ['NotFoundException'] },
      };
      watcher = await createWatcher(mockConfig);
      const request = createMockRequest();
      const host = createMockHost(request, mockResponse);
      const error = new Error('Test error');

      // Act
      watcher.catch(error, host);

      // Assert
      expect(mockCollector.collectImmediate).toHaveBeenCalled();
    });
  });

  // ============================================================================
  // Exception Collection
  // ============================================================================

  describe('Exception Collection', () => {
    beforeEach(async () => {
      watcher = await createWatcher(mockConfig);
    });

    it('should collect exception with full payload', async () => {
      // Arrange
      const request = createMockRequest({
        method: 'POST',
        originalUrl: '/api/users/create',
        body: { email: 'test@example.com' },
        nestlensRequestId: 'req-456',
      });
      const host = createMockHost(request, mockResponse);
      const error = new Error('Something went wrong');
      error.stack = 'Error: Something went wrong\n    at test.ts:10';

      // Act
      watcher.catch(error, host);

      // Assert
      expect(mockCollector.collectImmediate).toHaveBeenCalledWith(
        'exception',
        expect.objectContaining({
          name: 'Error',
          message: 'Something went wrong',
          stack: error.stack,
          context: 'HTTP',
          request: {
            method: 'POST',
            url: '/api/users/create',
            body: { email: 'test@example.com' },
          },
        }),
        'req-456',
      );
    });

    it('should use collectImmediate for exceptions', async () => {
      // Arrange
      const request = createMockRequest();
      const host = createMockHost(request, mockResponse);
      const error = new Error('Critical error');

      // Act
      watcher.catch(error, host);

      // Assert
      expect(mockCollector.collectImmediate).toHaveBeenCalled();
      expect(mockCollector.collect).not.toHaveBeenCalled();
    });

    it('should collect exception name and message', async () => {
      // Arrange
      const request = createMockRequest();
      const host = createMockHost(request, mockResponse);

      class CustomError extends Error {
        constructor(message: string) {
          super(message);
          this.name = 'CustomError';
        }
      }
      const error = new CustomError('Custom error occurred');

      // Act
      watcher.catch(error, host);

      // Assert
      expect(mockCollector.collectImmediate).toHaveBeenCalledWith(
        'exception',
        expect.objectContaining({
          name: 'CustomError',
          message: 'Custom error occurred',
        }),
        expect.any(String),
      );
    });
  });

  // ============================================================================
  // Path Skipping
  // ============================================================================

  describe('Path Skipping', () => {
    beforeEach(async () => {
      watcher = await createWatcher(mockConfig);
    });

    it('should skip NestLens dashboard paths', async () => {
      // Arrange
      const request = createMockRequest({ path: '/__nestlens/dashboard' });
      const host = createMockHost(request, mockResponse);
      const error = new Error('Dashboard error');

      // Act
      watcher.catch(error, host);

      // Assert
      expect(mockCollector.collectImmediate).not.toHaveBeenCalled();
    });

    it('should skip NestLens API paths', async () => {
      // Arrange
      const request = createMockRequest({ path: '/__nestlens__/api/entries' });
      const host = createMockHost(request, mockResponse);
      const error = new Error('API error');

      // Act
      watcher.catch(error, host);

      // Assert
      expect(mockCollector.collectImmediate).not.toHaveBeenCalled();
    });

    // This asserted `/__nestlens-api/entries` — a path NestLens has never
    // served — and passed because the mount point was compared with
    // `startsWith`. It is the application's route, and its failures are the
    // ones a reader came here to see.
    it('records a failure on a route that starts with the mount point', async () => {
      // Arrange
      const request = createMockRequest({ path: '/__nestlens-api/entries' });
      const host = createMockHost(request, mockResponse);
      const error = new Error('API error');

      // Act
      watcher.catch(error, host);

      // Assert
      expect(mockCollector.collectImmediate).toHaveBeenCalled();
    });

    it('should collect exceptions on regular paths', async () => {
      // Arrange
      const request = createMockRequest({ path: '/api/users' });
      const host = createMockHost(request, mockResponse);
      const error = new Error('Regular error');

      // Act
      watcher.catch(error, host);

      // Assert
      expect(mockCollector.collectImmediate).toHaveBeenCalled();
    });

    it('should use custom NestLens path from config', async () => {
      // Arrange
      mockConfig.path = '/custom-debug';
      watcher = await createWatcher(mockConfig);
      const request = createMockRequest({ path: '/custom-debug/stats' });
      const host = createMockHost(request, mockResponse);
      const error = new Error('Debug error');

      // Act
      watcher.catch(error, host);

      // Assert
      expect(mockCollector.collectImmediate).not.toHaveBeenCalled();
    });
  });

  // ============================================================================
  // Ignored Exceptions
  // ============================================================================

  describe('Ignored Exceptions', () => {
    it('should skip ignored exceptions by name', async () => {
      // Arrange
      mockConfig.watchers = {
        exception: {
          enabled: true,
          ignoreExceptions: ['NotFoundException', 'UnauthorizedException'],
        },
      };
      watcher = await createWatcher(mockConfig);

      class NotFoundException extends Error {
        constructor() {
          super('Not Found');
          this.name = 'NotFoundException';
        }
      }

      const request = createMockRequest();
      const host = createMockHost(request, mockResponse);
      const error = new NotFoundException();

      // Act
      watcher.catch(error, host);

      // Assert
      expect(mockCollector.collectImmediate).not.toHaveBeenCalled();
    });

    it('should collect non-ignored exceptions', async () => {
      // Arrange
      mockConfig.watchers = {
        exception: { enabled: true, ignoreExceptions: ['NotFoundException'] },
      };
      watcher = await createWatcher(mockConfig);

      const request = createMockRequest();
      const host = createMockHost(request, mockResponse);
      const error = new Error('Internal error');

      // Act
      watcher.catch(error, host);

      // Assert
      expect(mockCollector.collectImmediate).toHaveBeenCalled();
    });
  });

  // ============================================================================
  // HTTP Exception Handling
  // ============================================================================

  describe('HTTP Exception Handling', () => {
    beforeEach(async () => {
      watcher = await createWatcher(mockConfig);
    });

    it('should extract status code from HttpException', async () => {
      // Arrange
      const request = createMockRequest();
      const host = createMockHost(request, mockResponse);
      const error = new HttpException('Not Found', 404);

      // Act
      watcher.catch(error, host);

      // Assert
      expect(mockCollector.collectImmediate).toHaveBeenCalledWith(
        'exception',
        expect.objectContaining({
          code: 404,
        }),
        expect.any(String),
      );
      expect(mockResponse.status).toHaveBeenCalledWith(404);
    });

    it('should respond with HttpException response', async () => {
      // Arrange
      const request = createMockRequest();
      const host = createMockHost(request, mockResponse);
      const error = new HttpException({ message: 'Bad Request', errors: ['Invalid email'] }, 400);

      // Act
      watcher.catch(error, host);

      // Assert
      expect(mockResponse.status).toHaveBeenCalledWith(400);
      expect(mockResponse.json).toHaveBeenCalledWith({
        message: 'Bad Request',
        errors: ['Invalid email'],
      });
    });

    it('should respond with 500 for non-HttpException', async () => {
      // Arrange
      const request = createMockRequest();
      const host = createMockHost(request, mockResponse);
      const error = new Error('Internal error');

      // Act
      watcher.catch(error, host);

      // Assert — Nest's own wording, because the response is Nest's own. The
      // thrown message used to go out in the body, which is a message the
      // application chose not to publish.
      expect(mockResponse.status).toHaveBeenCalledWith(500);
      expect(mockResponse.json).toHaveBeenCalledWith({
        statusCode: 500,
        message: 'Internal server error',
      });
    });

    it('keeps the status an http-errors failure carries', async () => {
      // What body-parser, serve-static and much else throw: not an
      // `HttpException`, but carrying its own status. This used to answer 500.
      // A real `http-errors` error, not a lookalike: NestJS 12 recognises it by
      // `expose` and `status` as well as `statusCode`, and an `Error` with only
      // `statusCode` attached is a 500 there.
      const host = createMockHost(createMockRequest(), mockResponse);
      const error = createError(413, 'request entity too large');

      watcher.catch(error, host);

      expect(mockResponse.status).toHaveBeenCalledWith(413);
      expect(mockResponse.json).toHaveBeenCalledWith({
        statusCode: 413,
        message: 'request entity too large',
      });
    });

    it('writes nothing to a response that has already been sent', async () => {
      const sent = { ...createMockResponse(), headersSent: true } as unknown as Response;
      const host = createMockHost(createMockRequest(), sent);

      watcher.catch(new Error('too late'), host);

      expect((sent as unknown as { json: Mock }).json).not.toHaveBeenCalled();
      expect((sent as unknown as { end: Mock }).end).toHaveBeenCalled();
    });
  });

  // ============================================================================
  // Error Code Extraction
  // ============================================================================

  describe('Error Code Extraction', () => {
    beforeEach(async () => {
      watcher = await createWatcher(mockConfig);
    });

    it('should extract code property from custom errors', async () => {
      // Arrange
      const request = createMockRequest();
      const host = createMockHost(request, mockResponse);

      class DatabaseError extends Error {
        code = 'ECONNREFUSED';
        constructor() {
          super('Connection refused');
          this.name = 'DatabaseError';
        }
      }
      const error = new DatabaseError();

      // Act
      watcher.catch(error, host);

      // Assert
      expect(mockCollector.collectImmediate).toHaveBeenCalledWith(
        'exception',
        expect.objectContaining({
          code: 'ECONNREFUSED',
        }),
        expect.any(String),
      );
    });

    it('should extract numeric code from errors', async () => {
      // Arrange
      const request = createMockRequest();
      const host = createMockHost(request, mockResponse);

      class SystemError extends Error {
        code = 11;
        constructor() {
          super('Resource busy');
          this.name = 'SystemError';
        }
      }
      const error = new SystemError();

      // Act
      watcher.catch(error, host);

      // Assert
      expect(mockCollector.collectImmediate).toHaveBeenCalledWith(
        'exception',
        expect.objectContaining({
          code: 11,
        }),
        expect.any(String),
      );
    });

    it('should return undefined for errors without code', async () => {
      // Arrange
      const request = createMockRequest();
      const host = createMockHost(request, mockResponse);
      const error = new Error('Simple error');

      // Act
      watcher.catch(error, host);

      // Assert
      expect(mockCollector.collectImmediate).toHaveBeenCalledWith(
        'exception',
        expect.objectContaining({
          code: undefined,
        }),
        expect.any(String),
      );
    });
  });

  // ============================================================================
  // Context Detection
  // ============================================================================

  describe('Context Detection', () => {
    beforeEach(async () => {
      watcher = await createWatcher(mockConfig);
    });

    it('should detect HTTP context', async () => {
      // Arrange
      const request = createMockRequest();
      const host = createMockHost(request, mockResponse, 'http');

      // Act
      watcher.catch(new Error('Test'), host);

      // Assert
      expect(mockCollector.collectImmediate).toHaveBeenCalledWith(
        'exception',
        expect.objectContaining({
          context: 'HTTP',
        }),
        expect.any(String),
      );
    });

    it("records an RPC exception and answers with Nest's own reply for it", async () => {
      // Arrange
      const message = new TcpContext([{} as never, 'orders.create']);
      const host = {
        getType: () => 'rpc',
        getArgByIndex: (index: number) => [{ id: 1 }, message][index],
        getArgs: () => [{ id: 1 }, message],
      } as unknown as ArgumentsHost;
      const exception = new RpcException({ code: 'E_STOCK', message: 'out of stock' });

      // Act
      const reply = watcher.catch(exception, host) as Observable<unknown>;

      // Assert: the reply the caller would get without NestLens, as an error.
      await expect(lastValueFrom(reply)).rejects.toEqual({
        code: 'E_STOCK',
        message: 'out of stock',
      });
      expect(mockCollector.collectImmediate).toHaveBeenCalledWith(
        'exception',
        expect.objectContaining({
          name: 'RpcException',
          context: 'RPC',
          origin: { type: 'message', pattern: 'orders.create', transport: 'tcp', data: { id: 1 } },
        }),
        undefined,
      );
    });

    describe("when the handler's data was not captured", () => {
      const rpcHost = (): ArgumentsHost => {
        const message = new TcpContext([{} as never, 'orders.create']);
        return {
          getType: () => 'rpc',
          getArgByIndex: (index: number) => [{ id: 1 }, message][index],
          getArgs: () => [{ id: 1 }, message],
        } as unknown as ArgumentsHost;
      };

      const recorded = (): Record<string, unknown> =>
        mockCollector.collectImmediate.mock.calls[0][1] as Record<string, unknown>;

      it('keeps a message out, and names watchers.message.captureData', async () => {
        watcher = await createWatcher({
          ...mockConfig,
          watchers: { ...mockConfig.watchers, message: { captureData: false } },
        });

        await lastValueFrom(
          watcher.catch(new RpcException('no'), rpcHost()) as Observable<unknown>,
        ).catch(() => undefined);

        expect((recorded().origin as Record<string, unknown>).data).toBeUndefined();
        expect(JSON.stringify(recorded())).not.toContain('"id":1');
        expect(recorded().notCaptured).toEqual([
          { field: 'origin.data', option: 'watchers.message.captureData' },
        ]);
      });

      it('names watchers.websocket.captureData for a gateway event', async () => {
        watcher = await createWatcher({
          ...mockConfig,
          watchers: { ...mockConfig.watchers, websocket: { captureData: false } },
        });

        watcher.recordOutsideHttp(
          new Error('full'),
          { type: 'websocket', pattern: 'join' },
          undefined,
          'ws-1',
        );

        expect(recorded().notCaptured).toEqual([
          { field: 'origin.data', option: 'watchers.websocket.captureData' },
        ]);
      });

      it('lists nothing when the data is captured', async () => {
        await lastValueFrom(
          watcher.catch(new RpcException('no'), rpcHost()) as Observable<unknown>,
        ).catch(() => undefined);

        expect(recorded()).not.toHaveProperty('notCaptured');
        expect((recorded().origin as Record<string, unknown>).data).toEqual({ id: 1 });
      });

      it('lists nothing on an HTTP exception, whose request has no origin', async () => {
        watcher = await createWatcher({
          ...mockConfig,
          watchers: { ...mockConfig.watchers, message: { captureData: false } },
        });

        watcher.catch(new Error('Test'), createMockHost(createMockRequest(), mockResponse, 'http'));

        expect(recorded()).not.toHaveProperty('notCaptured');
      });
    });

    it('records an RPC message once, whichever path sees its exception first', async () => {
      // Arrange
      const message = new TcpContext([{} as never, 'orders.create']);
      const host = {
        getType: () => 'rpc',
        getArgByIndex: (index: number) => [{}, message][index],
      } as unknown as ArgumentsHost;
      const exception = new Error('boom');
      const origin = { type: 'message' as const, pattern: 'orders.create', transport: 'tcp' };

      // Act
      watcher.recordOutsideHttp(exception, origin, message, 'msg-1');
      await lastValueFrom(watcher.catch(exception, host) as Observable<unknown>).catch(
        () => undefined,
      );

      // Assert
      expect(mockCollector.collectImmediate).toHaveBeenCalledTimes(1);
    });

    describe('on a transport whose context is not an object', () => {
      const origin = { type: 'message' as const, pattern: 'orders.create', transport: 'custom' };
      const hostWith = (context: unknown) =>
        ({
          getType: () => 'rpc',
          getArgByIndex: (index: number) => [{ id: 1 }, context][index],
        }) as unknown as ArgumentsHost;
      /** One message as Nest runs it: the interceptor sees the exception, then the filter. */
      const fail = async (thrown: unknown, context: unknown): Promise<void> => {
        watcher.recordOutsideHttp(thrown, origin, undefined, 'msg-1');
        await lastValueFrom(watcher.catch(thrown, hostWith(context)) as Observable<unknown>).catch(
          () => undefined,
        );
      };

      it.each([
        ['an undefined context', undefined],
        ['a string context', 'orders.create'],
        ['a numeric context', 7],
      ])('records an exception once with %s', async (_name, context) => {
        await fail(new Error('boom'), context);

        expect(mockCollector.collectImmediate).toHaveBeenCalledTimes(1);
      });

      it('records a thrown string once', async () => {
        await fail('boom', undefined);

        expect(mockCollector.collectImmediate).toHaveBeenCalledTimes(1);
      });

      it('records one exception object thrown by two messages twice', async () => {
        const constant = new RpcException('out of stock');

        await fail(constant, undefined);
        await fail(constant, undefined);

        expect(mockCollector.collectImmediate).toHaveBeenCalledTimes(2);
      });

      it('records what only the filter sees, such as a guard’s refusal', async () => {
        await lastValueFrom(
          watcher.catch(new Error('forbidden'), hostWith(undefined)) as Observable<unknown>,
        ).catch(() => undefined);

        expect(mockCollector.collectImmediate).toHaveBeenCalledTimes(1);
      });
    });

    it('answers a WebSocket exception as Nest does, which it records from the gateway', async () => {
      // Arrange: a filter on a gateway is reached only through @UseFilters().
      const client = { emit: vi.fn() };
      const host = {
        getType: () => 'ws',
        switchToWs: () => ({
          getClient: () => client,
          getData: () => ({ room: 1 }),
          getPattern: () => 'join',
        }),
      } as unknown as ArgumentsHost;

      // Act
      watcher.catch(new WsException('the room is full'), host);

      // Assert
      expect(client.emit).toHaveBeenCalledWith(
        'exception',
        expect.objectContaining({ status: 'error', message: 'the room is full' }),
      );
      expect(mockCollector.collectImmediate).not.toHaveBeenCalled();
    });

    it('should skip GraphQL context and re-throw exception', async () => {
      // Arrange
      const request = createMockRequest();
      const host = createMockHost(request, mockResponse, 'graphql');
      const error = new Error('Test');

      // Act & Assert
      expect(() => watcher.catch(error, host)).toThrow(error);
      expect(mockCollector.collectImmediate).not.toHaveBeenCalled();
    });
  });

  // ============================================================================
  // Request Info Capture
  // ============================================================================

  describe('Request Info Capture', () => {
    beforeEach(async () => {
      watcher = await createWatcher(mockConfig);
    });

    it('should capture request method and URL', async () => {
      // Arrange
      const request = createMockRequest({
        method: 'DELETE',
        originalUrl: '/api/users/123',
      });
      const host = createMockHost(request, mockResponse);

      // Act
      watcher.catch(new Error('Delete error'), host);

      // Assert
      expect(mockCollector.collectImmediate).toHaveBeenCalledWith(
        'exception',
        expect.objectContaining({
          request: expect.objectContaining({
            method: 'DELETE',
            url: '/api/users/123',
          }),
        }),
        expect.any(String),
      );
    });

    describe("by the request watcher's body options", () => {
      const recorded = (): Record<string, unknown> =>
        mockCollector.collectImmediate.mock.calls[0][1] as Record<string, unknown>;

      it('keeps the body out with captureBody off, and names the option', async () => {
        watcher = await createWatcher({
          ...mockConfig,
          watchers: { ...mockConfig.watchers, request: { captureBody: false } },
        });

        watcher.catch(
          new Error('boom'),
          createMockHost(createMockRequest({ body: { card: '4111' } }), mockResponse),
        );

        expect((recorded().request as Record<string, unknown>).body).toBeUndefined();
        expect(JSON.stringify(recorded())).not.toContain('4111');
        expect(recorded().notCaptured).toEqual([
          { field: 'request.body', option: 'watchers.request.captureBody' },
        ]);
      });

      it('bounds the body by maxBodySize, as the request entry does', async () => {
        watcher = await createWatcher({
          ...mockConfig,
          watchers: { ...mockConfig.watchers, request: { maxBodySize: 16 } },
        });

        watcher.catch(
          new Error('boom'),
          createMockHost(createMockRequest({ body: { text: 'x'.repeat(500) } }), mockResponse),
        );

        expect((recorded().request as Record<string, unknown>).body).toEqual({
          _truncated: true,
          _size: expect.any(Number),
        });
      });

      it.each([
        ['0', 0],
        ['false', false],
        ['an empty string', ''],
      ])('records a body of %s as the request entry does', async (_name, body) => {
        watcher.catch(new Error('boom'), createMockHost(createMockRequest({ body }), mockResponse));

        expect(recorded().request).toHaveProperty('body', body);
      });

      it('records no body for null, as the request entry does', async () => {
        watcher.catch(
          new Error('boom'),
          createMockHost(createMockRequest({ body: null }), mockResponse),
        );

        expect((recorded().request as Record<string, unknown>).body).toBeUndefined();
      });

      it('lists nothing with the defaults', async () => {
        watcher.catch(new Error('boom'), createMockHost(createMockRequest(), mockResponse));

        expect(recorded()).not.toHaveProperty('notCaptured');
        expect((recorded().request as Record<string, unknown>).body).toEqual({ name: 'Test User' });
      });
    });

    it('should capture request body', async () => {
      // Arrange
      const request = createMockRequest({
        body: {
          username: 'testuser',
          email: 'test@example.com',
          password: 'secret123',
        },
      });
      const host = createMockHost(request, mockResponse);

      // Act
      watcher.catch(new Error('Validation error'), host);

      // Assert
      expect(mockCollector.collectImmediate).toHaveBeenCalledWith(
        'exception',
        expect.objectContaining({
          request: expect.objectContaining({
            body: {
              username: 'testuser',
              email: 'test@example.com',
              password: 'secret123',
            },
          }),
        }),
        expect.any(String),
      );
    });

    it('should use url when originalUrl is not available', async () => {
      // Arrange
      const request = createMockRequest({
        originalUrl: undefined,
        url: '/fallback/url',
      });
      const host = createMockHost(request, mockResponse);

      // Act
      watcher.catch(new Error('Test'), host);

      // Assert
      expect(mockCollector.collectImmediate).toHaveBeenCalledWith(
        'exception',
        expect.objectContaining({
          request: expect.objectContaining({
            url: '/fallback/url',
          }),
        }),
        expect.any(String),
      );
    });
  });
});
