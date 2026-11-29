/**
 * `setupBullMQQueue()` reads the queue's events where the queue keeps them.
 *
 * It built its `QueueEvents` from `(await queue.client).options`. BullMQ 6 has
 * no `queue.client` — the client moved behind `queue.backend` — so the
 * connection was `undefined` and the events were read from localhost,
 * database 0, prefix `bull`; and on BullMQ 3 to 5 the queue's prefix was never
 * passed. The example application, with its queue in another database under
 * its own prefix, ran every job and recorded none, while the watcher said it
 * was recording. This is that queue: database 13, a prefix of its own, real
 * Redis and the real BullMQ.
 *
 * The Redis half runs when `REDIS_URL` is set, as in CI. It deletes what it
 * wrote. The half without a server runs everywhere.
 *
 * Following AAA (Arrange-Act-Assert).
 */
import { describe, it, expect, vi, afterEach } from 'vitest';
import type { Mocked } from 'vitest';
import { Test } from '@nestjs/testing';
import { Queue, Worker } from 'bullmq';
import { CollectorService } from '../../core/collector.service';
import { withDatabase } from '../../core/storage/redis-url';
import { NESTLENS_CONFIG } from '../../nestlens.config';
import { JobWatcher } from '../../watchers/job.watcher';
import type { JobEntry } from '../../types';

const REDIS_URL = process.env.REDIS_URL;
const PREFIX = 'nestlens-job-test';

const watcherWith = async (): Promise<{
  watcher: JobWatcher;
  collector: Mocked<CollectorService>;
}> => {
  const collector = { collect: vi.fn() } as unknown as Mocked<CollectorService>;
  const moduleRef = await Test.createTestingModule({
    providers: [
      JobWatcher,
      { provide: CollectorService, useValue: collector },
      { provide: NESTLENS_CONFIG, useValue: { watchers: { job: true } } },
    ],
  }).compile();
  return { watcher: moduleRef.get(JobWatcher), collector };
};

const statusesOf = (collector: Mocked<CollectorService>, job: string): string[] =>
  collector.collect.mock.calls
    .filter(([type]) => type === 'job')
    .map(([, payload]) => payload as JobEntry['payload'])
    .filter((payload) => payload.name === job)
    .map((payload) => payload.status);

const closers: (() => Promise<unknown>)[] = [];

afterEach(async () => {
  for (const close of closers.splice(0).reverse()) await close();
});

describe.skipIf(!REDIS_URL)('setupBullMQQueue against Redis', () => {
  it('records the jobs of a queue in another database, under its own prefix', async () => {
    const connection = { url: withDatabase(REDIS_URL as string, 13) };
    const queue = new Queue('invoices', { connection, prefix: PREFIX });
    closers.push(async () => {
      await queue.obliterate({ force: true });
      await queue.close();
    });
    const { watcher, collector } = await watcherWith();
    closers.push(() => watcher.onModuleDestroy());

    await watcher.setupBullMQQueue(queue);

    // Added straight away, before the QueueEvents has necessarily connected:
    // it reads on from where the stream stood when setup began.
    await queue.add('send-invoice', { orderId: 7 });

    const worker = new Worker('invoices', async () => ({ sent: true }), {
      connection,
      prefix: PREFIX,
    });
    closers.push(() => worker.close());

    await vi.waitFor(() => expect(statusesOf(collector, 'send-invoice')).toContain('completed'), {
      timeout: 10_000,
      interval: 50,
    });
    expect(statusesOf(collector, 'send-invoice')).toEqual(
      expect.arrayContaining(['waiting', 'active', 'completed']),
    );
    expect(watcher.watcherStatus().state).toBe('recording');
  });

  it('records one queue and names the other that cannot connect', async () => {
    const connection = { url: withDatabase(REDIS_URL as string, 13) };
    const reachable = new Queue('reachable', { connection, prefix: PREFIX });
    const unreachable = new Queue('unreachable', { connection: { host: '127.0.0.1', port: 1 } });
    unreachable.on('error', () => undefined);
    closers.push(async () => {
      await reachable.obliterate({ force: true });
      await reachable.close();
    });
    closers.push(() => unreachable.close());
    const { watcher } = await watcherWith();
    closers.push(() => watcher.onModuleDestroy());

    await watcher.setupBullMQQueue(reachable);
    await watcher.setupBullMQQueue(unreachable);

    await vi.waitFor(() => expect(watcher.watcherStatus().state).toBe('recording'), {
      timeout: 5_000,
    });
    const { reason } = watcher.watcherStatus();
    expect(reason).toContain('1 queue');
    expect(reason).toContain('unreachable');
    expect(reason).not.toContain('127.0.0.1');
  });
});

describe('setupBullMQQueue without a server to reach', () => {
  const silenced = (watcher: JobWatcher): void => {
    const logger = (watcher as unknown as { logger: Record<string, () => void> }).logger;
    vi.spyOn(logger, 'error').mockImplementation(() => undefined);
    vi.spyOn(logger, 'debug').mockImplementation(() => undefined);
  };

  // ioredis's default retry strategy retries for ever, and the client a
  // queue's lookups wait for never arrives. Awaited in onModuleInit, as the
  // documentation shows, a setup that waited for it held the application's
  // bootstrap for ever (measured in review on BullMQ 6).
  it('resolves promptly with the default retry strategy, and says it is still connecting', async () => {
    const queue = new Queue('unreachable', { connection: { host: '127.0.0.1', port: 1 } });
    queue.on('error', () => undefined);
    closers.push(() => queue.close());
    const { watcher } = await watcherWith();
    closers.push(() => watcher.onModuleDestroy());
    silenced(watcher);

    const started = Date.now();
    await watcher.setupBullMQQueue(queue);

    expect(Date.now() - started).toBeLessThan(3_000);
    await vi.waitFor(() => expect(watcher.watcherStatus().reason).toContain('ECONNREFUSED'));
    const status = watcher.watcherStatus();
    expect(status.state).toBe('waiting');
    expect(status.reason).toContain('unreachable');
    expect(status.reason).toContain('still connecting');
    expect(status.reason).not.toContain('127.0.0.1');
  });

  it('stays waiting, and says why, when the QueueEvents gives up connecting', async () => {
    const connection = {
      host: '127.0.0.1',
      port: 1,
      maxRetriesPerRequest: null,
      retryStrategy: (): null => null,
    };
    const queue = new Queue('unreachable', { connection, prefix: PREFIX });
    queue.on('error', () => undefined);
    closers.push(() => queue.close().catch(() => undefined));
    const { watcher } = await watcherWith();
    closers.push(() => watcher.onModuleDestroy());
    const logged = vi
      .spyOn((watcher as unknown as { logger: { error: (m: string) => void } }).logger, 'error')
      .mockImplementation(() => undefined);

    await watcher.setupBullMQQueue(queue);

    await vi.waitFor(() => expect(watcher.watcherStatus().reason).toContain('could not connect'));
    const status = watcher.watcherStatus();
    expect(status.state).toBe('waiting');
    expect(status.reason).not.toContain('127.0.0.1');
    expect(logged.mock.calls.flat().join(' ')).not.toContain('127.0.0.1');
  });
});
