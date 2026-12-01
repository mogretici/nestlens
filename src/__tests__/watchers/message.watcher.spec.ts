/**
 * The message watcher's options and status, against a handler it is bound to.
 *
 * The transports themselves are driven in microservice-messages.integration;
 * this covers what the configuration changes about what is recorded.
 */
import { describe, expect, it, vi } from 'vitest';
import { CallHandler, Controller, ExecutionContext } from '@nestjs/common';
import { DiscoveryService } from '@nestjs/core';
import { EventPattern, GrpcMethod, MessagePattern, NatsContext } from '@nestjs/microservices';
import { firstValueFrom, of, throwError } from 'rxjs';
import { CollectorService } from '../../core/collector.service';
import { DataMaskerService } from '../../core/data-masker.service';
import { ENTRY_PAYLOAD_SHAPES } from '../../core/entry-payload-shapes';
import { MessageWatcherConfig } from '../../nestlens.config';
import { MessageEntry } from '../../types';
import { ExceptionWatcher } from '../../watchers/exception.watcher';
import { MessageWatcher } from '../../watchers/message.watcher';

@Controller()
class OrdersController {
  @MessagePattern({ cmd: 'order.get' })
  get(): unknown {
    return undefined;
  }

  @EventPattern('order.created')
  created(_order: unknown): void {}

  plain(): void {}
}

@Controller()
class HeroesController {
  @GrpcMethod('HeroesService', 'FindOne')
  findOne(): unknown {
    return undefined;
  }
}

const discovery = (controllers: unknown[]): DiscoveryService =>
  ({
    getControllers: () => controllers.map((metatype) => ({ metatype })),
    getProviders: () => [],
  }) as unknown as DiscoveryService;

const make = (
  message: boolean | MessageWatcherConfig,
  controllers: unknown[] = [OrdersController],
  exceptions?: ExceptionWatcher,
): { watcher: MessageWatcher; collect: ReturnType<typeof vi.fn> } => {
  const collect = vi.fn();
  const watcher = new MessageWatcher(
    { collect } as unknown as CollectorService,
    { watchers: { message } },
    discovery(controllers),
    exceptions,
  );
  return { watcher, collect };
};

const rpcContext = (handler: (...args: never[]) => unknown, data: unknown): ExecutionContext => {
  const headers = new Map([
    ['authorization', 'Bearer secret'],
    ['x-trace', 't-1'],
  ]);
  const args = [data, new NatsContext(['orders.get', headers] as never)];

  return {
    getType: () => 'rpc',
    getHandler: () => handler,
    getClass: () => OrdersController,
    getArgByIndex: (index: number) => args[index],
    getArgs: () => args,
  } as unknown as ExecutionContext;
};

const answering = (value: unknown): CallHandler => ({ handle: () => of(value) });

const recorded = (collect: ReturnType<typeof vi.fn>): MessageEntry['payload'] => {
  expect(collect).toHaveBeenCalledTimes(1);
  expect(collect.mock.calls[0][0]).toBe('message');
  return collect.mock.calls[0][1] as MessageEntry['payload'];
};

/** What storage receives: the watcher's payload, masked by the collector. */
const stored = (collect: ReturnType<typeof vi.fn>): MessageEntry['payload'] =>
  new DataMaskerService().maskPayload(
    recorded(collect),
    ENTRY_PAYLOAD_SHAPES.message,
  ) as MessageEntry['payload'];

describe('MessageWatcher', () => {
  it('records the transport, the headers with their credentials masked, and the answer', async () => {
    const { watcher, collect } = make(true);

    await firstValueFrom(
      watcher.intercept(rpcContext(OrdersController.prototype.get, { id: 4 }), answering('ok')),
    );
    watcher.onModuleDestroy();

    expect(stored(collect)).toMatchObject({
      transport: 'nats',
      pattern: 'orders.get',
      kind: 'request',
      handler: 'OrdersController.get',
      data: { id: 4 },
      response: 'ok',
      status: 'completed',
      context: {
        subject: 'orders.get',
        headers: { authorization: '***REDACTED***', 'x-trace': 't-1' },
      },
    });
  });

  it("records a gRPC call's service, method and metadata", async () => {
    const { watcher, collect } = make(true, [HeroesController]);
    class Metadata {
      getMap(): Record<string, unknown> {
        return { authorization: 'Bearer secret', 'x-tenant': 'eu' };
      }
    }
    const args = [{ id: 1 }, new Metadata(), {}];
    const grpc = {
      getType: () => 'rpc',
      getHandler: () => HeroesController.prototype.findOne,
      getClass: () => HeroesController,
      getArgByIndex: (index: number) => args[index],
    } as unknown as ExecutionContext;

    await firstValueFrom(watcher.intercept(grpc, answering({ name: 'Ada' })));
    watcher.onModuleDestroy();

    expect(stored(collect)).toMatchObject({
      transport: 'grpc',
      pattern: JSON.stringify(
        Reflect.getMetadata('microservices:pattern', HeroesController.prototype.findOne)[0],
      ),
      context: {
        service: 'HeroesService',
        method: 'FindOne',
        headers: { authorization: '***REDACTED***', 'x-tenant': 'eu' },
      },
    });
  });

  it('marks an @EventPattern handler as an event', async () => {
    const { watcher, collect } = make(true);

    await firstValueFrom(
      watcher.intercept(rpcContext(OrdersController.prototype.created, {}), answering(undefined)),
    );
    watcher.onModuleDestroy();

    expect(recorded(collect).kind).toBe('event');
  });

  it('leaves the data and the answer out when told to, and bounds them otherwise', async () => {
    const off = make({ captureData: false, captureResponse: false });
    await firstValueFrom(
      off.watcher.intercept(rpcContext(OrdersController.prototype.get, { id: 1 }), answering('a')),
    );
    off.watcher.onModuleDestroy();
    expect(recorded(off.collect)).toMatchObject({ data: undefined, response: undefined });

    const small = make({ maxPayloadSize: 10 });
    await firstValueFrom(
      small.watcher.intercept(
        rpcContext(OrdersController.prototype.get, { text: 'x'.repeat(100) }),
        answering('short'),
      ),
    );
    small.watcher.onModuleDestroy();
    expect(recorded(small.collect)).toMatchObject({
      data: { _truncated: true },
      response: 'short',
    });
  });

  it('says which option kept the data and the answer out', async () => {
    const off = make({ captureData: false, captureResponse: false });
    await firstValueFrom(
      off.watcher.intercept(rpcContext(OrdersController.prototype.get, { id: 1 }), answering('a')),
    );
    off.watcher.onModuleDestroy();

    expect(recorded(off.collect).notCaptured).toEqual([
      { field: 'data', option: 'watchers.message.captureData' },
      { field: 'response', option: 'watchers.message.captureResponse' },
    ]);
  });

  it('lists nothing as not captured when both are on', async () => {
    const on = make(true);
    await firstValueFrom(
      on.watcher.intercept(rpcContext(OrdersController.prototype.get, { id: 1 }), answering('a')),
    );
    on.watcher.onModuleDestroy();

    expect(recorded(on.collect)).not.toHaveProperty('notCaptured');
  });

  it('does not list the answer of an event handler, which gives none', async () => {
    const off = make({ captureResponse: false });
    await firstValueFrom(
      off.watcher.intercept(
        rpcContext(OrdersController.prototype.created, {}),
        answering(undefined),
      ),
    );
    off.watcher.onModuleDestroy();

    expect(recorded(off.collect)).not.toHaveProperty('notCaptured');
  });

  it('does not list the answer of a handler that failed, which has none to keep', async () => {
    const off = make({ captureResponse: false });
    await expect(
      firstValueFrom(
        off.watcher.intercept(rpcContext(OrdersController.prototype.get, {}), {
          handle: () => throwError(() => new Error('down')),
        }),
      ),
    ).rejects.toThrow('down');
    off.watcher.onModuleDestroy();

    expect(recorded(off.collect)).not.toHaveProperty('notCaptured');
  });

  it('records nothing for an ignored pattern, and the handler still answers', async () => {
    const { watcher, collect } = make({ ignorePatterns: ['orders.get'] });

    const answer = await firstValueFrom(
      watcher.intercept(rpcContext(OrdersController.prototype.get, {}), answering('still')),
    );
    watcher.onModuleDestroy();

    expect(answer).toBe('still');
    expect(collect).not.toHaveBeenCalled();
  });

  it("masks a thrown object's credentials in the failure it records", async () => {
    const { watcher, collect } = make(true, [OrdersController]);
    const thrown = { code: 'E_DENIED', token: 'hunter7' };

    await expect(
      firstValueFrom(
        watcher.intercept(rpcContext(OrdersController.prototype.get, {}), {
          handle: () => throwError(() => thrown),
        }),
      ),
    ).rejects.toBe(thrown);
    watcher.onModuleDestroy();

    expect(recorded(collect).error).toBe('{"code":"E_DENIED","token":"***REDACTED***"}');
  });

  it('records a failure, hands the exception on, and rethrows it unchanged', async () => {
    const recordOutsideHttp = vi.fn();
    const { watcher, collect } = make(true, [OrdersController], {
      recordOutsideHttp,
    } as unknown as ExceptionWatcher);
    const thrown = new Error('no such order');

    await expect(
      firstValueFrom(
        watcher.intercept(rpcContext(OrdersController.prototype.get, {}), {
          handle: () => throwError(() => thrown),
        }),
      ),
    ).rejects.toBe(thrown);
    watcher.onModuleDestroy();

    expect(recorded(collect)).toMatchObject({ status: 'failed', error: 'no such order' });
    expect(recordOutsideHttp).toHaveBeenCalledWith(
      thrown,
      { type: 'message', pattern: 'orders.get', transport: 'nats', data: {} },
      expect.any(NatsContext),
      collect.mock.calls[0][2],
    );
  });

  it('passes every other context through untouched', async () => {
    const { watcher, collect } = make(true);
    const http = { getType: () => 'http' } as unknown as ExecutionContext;

    expect(await firstValueFrom(watcher.intercept(http, answering('page')))).toBe('page');
    watcher.onModuleDestroy();
    expect(collect).not.toHaveBeenCalled();
  });

  describe('status', () => {
    it('is recording, with the number of handlers it is bound to', () => {
      const { watcher } = make(true);

      expect(watcher.watcherStatus()).toMatchObject({
        state: 'recording',
        reason: expect.stringContaining('Bound to 2 '),
      });
      watcher.onModuleDestroy();
    });

    it('is waiting when no controller has a message handler, and says why', () => {
      const { watcher } = make(true, []);

      expect(watcher.watcherStatus()).toMatchObject({
        state: 'waiting',
        reason: expect.stringContaining('@MessagePattern or @EventPattern'),
        docs: expect.stringContaining('watchers/message#what-it-records'),
      });
    });

    it('is off, and binds nothing, when switched off', () => {
      const { watcher } = make(false);

      expect(watcher.watcherStatus().state).toBe('off');
      expect(Reflect.getMetadata('__interceptors__', OrdersController.prototype.get)).toBe(
        undefined,
      );
    });
  });
});
