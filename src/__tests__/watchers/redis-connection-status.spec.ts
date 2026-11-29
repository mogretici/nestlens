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
  it('is waiting, and says so, while an ioredis client is reconnecting', async () => {
    const status = await statusWith({ ...commands(), status: 'reconnecting' });

    expect(status.state).toBe('waiting');
    expect(status.reason).toContain('not connected');
    expect(status.reason).toContain('reconnecting');
  });

  it('is recording once an ioredis client is ready', async () => {
    expect((await statusWith({ ...commands(), status: 'ready' })).state).toBe('recording');
  });

  it('is waiting while a node-redis client is not ready', async () => {
    expect((await statusWith({ ...commands(), isReady: false })).state).toBe('waiting');
    expect((await statusWith({ ...commands(), isReady: true })).state).toBe('recording');
  });

  it('is recording a client that does not say', async () => {
    expect((await statusWith(commands())).state).toBe('recording');
  });
});
