/**
 * The WebSocket watcher's options and status, against a gateway it is bound to.
 *
 * Both adapters are driven for real in websocket-gateway.integration; this
 * covers what the configuration changes about what is recorded.
 */
import { describe, expect, it, vi } from 'vitest';
import { CallHandler, ExecutionContext, Injectable } from '@nestjs/common';
import { DiscoveryService } from '@nestjs/core';
import { SubscribeMessage, WebSocketGateway } from '@nestjs/websockets';
import { firstValueFrom, of, throwError } from 'rxjs';
import { CollectorService } from '../../core/collector.service';
import { WebSocketWatcherConfig } from '../../nestlens.config';
import { WebSocketEntry } from '../../types';
import { WebSocketWatcher } from '../../watchers/websocket.watcher';

@WebSocketGateway()
class RoomsGateway {
  @SubscribeMessage('join')
  join(): string {
    return 'joined';
  }

  @SubscribeMessage('leave')
  leave(): void {}
}

/** A provider with a method of the same decorator's shape, that is not a gateway. */
@Injectable()
class NotAGateway {
  @SubscribeMessage('nope')
  nope(): void {}
}

const discovery = (providers: unknown[]): DiscoveryService =>
  ({
    getControllers: () => [],
    getProviders: () => providers.map((metatype) => ({ metatype })),
  }) as unknown as DiscoveryService;

const make = (
  websocket: boolean | WebSocketWatcherConfig,
  providers: unknown[] = [RoomsGateway, NotAGateway],
): { watcher: WebSocketWatcher; collect: ReturnType<typeof vi.fn> } => {
  const collect = vi.fn();
  const watcher = new WebSocketWatcher(
    { collect } as unknown as CollectorService,
    { watchers: { websocket } },
    discovery(providers),
  );
  return { watcher, collect };
};

const wsContext = (client: unknown, data: unknown): ExecutionContext => {
  const args = [client, data, 'join'];

  return {
    getType: () => 'ws',
    getHandler: () => RoomsGateway.prototype.join,
    getClass: () => RoomsGateway,
    getArgByIndex: (index: number) => args[index],
    getArgs: () => args,
  } as unknown as ExecutionContext;
};

const answering = (value: unknown): CallHandler => ({ handle: () => of(value) });

const recorded = (collect: ReturnType<typeof vi.fn>): WebSocketEntry['payload'] => {
  expect(collect).toHaveBeenCalledTimes(1);
  expect(collect.mock.calls[0][0]).toBe('websocket');
  return collect.mock.calls[0][1] as WebSocketEntry['payload'];
};

describe('WebSocketWatcher', () => {
  it('binds the gateways only, and counts their handlers', () => {
    const { watcher } = make(true);

    expect(watcher.watcherStatus()).toMatchObject({
      state: 'recording',
      reason: expect.stringContaining('Bound to 2 '),
    });
    expect(Reflect.getMetadata('__interceptors__', NotAGateway.prototype.nope)).toBe(undefined);
    watcher.onModuleDestroy();
  });

  it('records what it can read off a client of an adapter it does not know', async () => {
    const { watcher, collect } = make(true);

    await firstValueFrom(watcher.intercept(wsContext({}, { room: 1 }), answering('joined')));
    watcher.onModuleDestroy();

    const payload = recorded(collect);
    expect(payload).toMatchObject({
      event: 'join',
      gateway: 'RoomsGateway',
      data: { room: 1 },
      response: 'joined',
      status: 'completed',
    });
    expect(payload.adapter).toBeUndefined();
  });

  it('leaves the data and the answer out when told to', async () => {
    const { watcher, collect } = make({ captureData: false, captureResponse: false });

    await firstValueFrom(watcher.intercept(wsContext({}, { room: 1 }), answering('joined')));
    watcher.onModuleDestroy();

    expect(recorded(collect)).toMatchObject({ data: undefined, response: undefined });
  });

  it('says which option kept the data and the answer out', async () => {
    const { watcher, collect } = make({ captureData: false, captureResponse: false });

    await firstValueFrom(watcher.intercept(wsContext({}, { room: 1 }), answering('joined')));
    watcher.onModuleDestroy();

    expect(recorded(collect).notCaptured).toEqual([
      { field: 'data', option: 'watchers.websocket.captureData' },
      { field: 'response', option: 'watchers.websocket.captureResponse' },
    ]);
  });

  it('lists nothing as not captured when both are on', async () => {
    const { watcher, collect } = make(true);

    await firstValueFrom(watcher.intercept(wsContext({}, { room: 1 }), answering('joined')));
    watcher.onModuleDestroy();

    expect(recorded(collect)).not.toHaveProperty('notCaptured');
  });

  it('does not list the answer of a handler that failed, which has none to keep', async () => {
    const { watcher, collect } = make({ captureResponse: false });

    await expect(
      firstValueFrom(
        watcher.intercept(wsContext({}, {}), { handle: () => throwError(() => new Error('x')) }),
      ),
    ).rejects.toThrow('x');
    watcher.onModuleDestroy();

    expect(recorded(collect)).not.toHaveProperty('notCaptured');
  });

  it('records nothing for an ignored event, and the handler still answers', async () => {
    const { watcher, collect } = make({ ignoreEvents: ['join'] });

    expect(await firstValueFrom(watcher.intercept(wsContext({}, {}), answering('ok')))).toBe('ok');
    watcher.onModuleDestroy();
    expect(collect).not.toHaveBeenCalled();
  });

  it('is waiting when no gateway has a handler, and says why', () => {
    const { watcher } = make(true, [NotAGateway]);

    expect(watcher.watcherStatus()).toMatchObject({
      state: 'waiting',
      reason: expect.stringContaining('@SubscribeMessage'),
      docs: expect.stringContaining('watchers/websocket#what-it-records'),
    });
  });

  it('is off, and binds nothing, when switched off', () => {
    const { watcher } = make(false);

    expect(watcher.watcherStatus().state).toBe('off');
    expect(Reflect.getMetadata('__interceptors__', RoomsGateway.prototype.join)).toBe(undefined);
  });
});
