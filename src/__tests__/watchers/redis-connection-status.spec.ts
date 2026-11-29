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
import { describe, it, expect, vi } from 'vitest';
import type { Mocked } from 'vitest';
import { Test } from '@nestjs/testing';
import { CollectorService } from '../../core/collector.service';
import { NESTLENS_CONFIG } from '../../nestlens.config';
import { NESTLENS_REDIS_CLIENT, RedisWatcher } from '../../watchers/redis.watcher';
import type { WatcherStatus } from '../../watchers/watcher-status';

const statusWith = async (client: Record<string, unknown>): Promise<WatcherStatus> => {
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
  return watcher.watcherStatus();
};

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

  it('is waiting for a node-redis client that is not open, recording one that is', async () => {
    expect((await statusWith({ ...commands(), isOpen: false })).state).toBe('waiting');
    expect((await statusWith({ ...commands(), isOpen: true, isReady: false })).state).toBe(
      'recording',
    );
  });

  it('is recording a client that does not say', async () => {
    expect((await statusWith(commands())).state).toBe('recording');
  });
});
