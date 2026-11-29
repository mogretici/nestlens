/**
 * The redis watcher says when the client it was handed is not connected.
 *
 * It wraps the client's commands, and reported `recording` from then on. With
 * the server unreachable — the example application started with `REDIS_URL`
 * at a port nothing listens on — ioredis retries for ever, every command
 * waits, and the tab stays empty while the status says it is recording. The
 * client says where it stands: ioredis's `status` is `ready` once connected,
 * node-redis's `isReady` is true.
 *
 * Following AAA (Arrange-Act-Assert).
 */
import { describe, it, expect, vi, afterEach } from 'vitest';
import { EventEmitter } from 'events';
import Redis from 'ioredis';
import type { Mocked } from 'vitest';
import { Test } from '@nestjs/testing';
import { CollectorService } from '../../core/collector.service';
import { NESTLENS_CONFIG } from '../../nestlens.config';
import { NESTLENS_REDIS_CLIENT, RedisWatcher } from '../../watchers/redis.watcher';
import type { WatcherStatus } from '../../watchers/watcher-status';

const watcherWith = async (client: object): Promise<RedisWatcher> => {
  const moduleRef = await Test.createTestingModule({
    providers: [
      RedisWatcher,
      {
        provide: CollectorService,
        useValue: { collect: vi.fn() } as unknown as Mocked<CollectorService>,
      },
      { provide: NESTLENS_CONFIG, useValue: { watchers: { redis: true } } },
      { provide: NESTLENS_REDIS_CLIENT, useValue: client },
    ],
  }).compile();
  const watcher = moduleRef.get(RedisWatcher);
  watcher.onModuleInit();
  return watcher;
};

const statusWith = async (client: Record<string, unknown>): Promise<WatcherStatus> =>
  (await watcherWith(client)).watcherStatus();

const commands = () => ({ get: vi.fn(), set: vi.fn() });

describe('the redis watcher', () => {
  it.each(['reconnecting', 'close', 'end'])(
    'is waiting, and says so, while an ioredis client is %s',
    async (state) => {
      const status = await statusWith({ ...commands(), status: state });

      expect(status.state).toBe('waiting');
      expect(status.reason).toContain(`not connected (status: ${state})`);
    },
  );

  // Every client starts by connecting; the startup report must not call that
  // a fault.
  it.each(['connecting', 'connect', 'ready'])(
    'is recording an ioredis client that is %s',
    async (state) => {
      expect((await statusWith({ ...commands(), status: state })).state).toBe('recording');
    },
  );

  it('is recording a lazyConnect client, whose first command connects it', async () => {
    const status = await statusWith({ ...commands(), status: 'wait' });

    expect(status.state).toBe('recording');
    expect(status.reason).toContain('its first command connects it');
    expect(status.reason).not.toContain('nothing is recorded');
  });

  it('is waiting for a node-redis client that is closed', async () => {
    expect((await statusWith({ ...commands(), isOpen: false })).state).toBe('waiting');
  });

  // node-redis keeps isOpen true while it retries (@redis/client 6.4); what
  // tells a client that lost its connection from one still making its first
  // is that it has said it is reconnecting, and not yet that it is ready.
  it('is waiting for a node-redis client that is reconnecting, recording again once ready', async () => {
    const client = Object.assign(new EventEmitter(), commands(), { isOpen: true, isReady: false });
    const watcher = await watcherWith(client);
    expect(watcher.watcherStatus().state).toBe('recording');

    client.emit('reconnecting');
    expect(watcher.watcherStatus()).toMatchObject({ state: 'waiting' });
    expect(watcher.watcherStatus().reason).toContain('reconnecting');

    Object.assign(client, { isReady: true });
    client.emit('ready');
    expect(watcher.watcherStatus().state).toBe('recording');
  });

  it('is recording a client that does not say', async () => {
    expect((await statusWith(commands())).state).toBe('recording');
  });

  it('takes its connection listeners off the client when the module closes', async () => {
    const client = Object.assign(new EventEmitter(), commands(), { status: 'ready' });
    const before = ['reconnecting', 'close', 'end', 'ready'].map((e) => client.listenerCount(e));
    const watcher = await watcherWith(client);
    expect(client.listenerCount('reconnecting')).toBe(before[0] + 1);

    watcher.onModuleDestroy();

    expect(['reconnecting', 'close', 'end', 'ready'].map((e) => client.listenerCount(e))).toEqual(
      before,
    );
  });

  describe('with a real ioredis client at an address that drops packets', () => {
    let client: Redis | undefined;
    afterEach(() => client?.disconnect());

    // Each attempt sits in `connecting` until connectTimeout; between attempts
    // it is `reconnecting`. Read off `status` alone it looked healthy most of
    // the time.
    it('is waiting once its first attempt has failed, even while it is connecting again', async () => {
      client = new Redis({
        host: '10.255.255.1',
        port: 6379,
        connectTimeout: 150,
        retryStrategy: () => 50,
      });
      client.on('error', () => undefined);
      const watcher = await watcherWith(client);

      await vi.waitFor(() => expect(watcher.watcherStatus().state).toBe('waiting'), {
        timeout: 3_000,
      });
      await vi.waitFor(() => expect(client?.status).toBe('connecting'), { timeout: 3_000 });
      expect(watcher.watcherStatus().state).toBe('waiting');
      expect(watcher.watcherStatus().reason).not.toContain('10.255.255.1');
    });
  });
});
