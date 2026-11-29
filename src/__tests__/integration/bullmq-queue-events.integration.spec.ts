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
    expect(watcher.watcherStatus().state).toBe('recording');

    const worker = new Worker('invoices', async () => ({ sent: true }), {
      connection,
      prefix: PREFIX,
    });
    closers.push(() => worker.close());

    await queue.add('send-invoice', { orderId: 7 });

    await vi.waitFor(() => expect(statusesOf(collector, 'send-invoice')).toContain('completed'), {
      timeout: 10_000,
      interval: 50,
    });
    expect(statusesOf(collector, 'send-invoice')).toEqual(
      expect.arrayContaining(['waiting', 'active', 'completed']),
    );
  });
});

describe('setupBullMQQueue without a server to reach', () => {
  it('stays waiting, and says why, when the QueueEvents cannot connect', async () => {
    const connection = {
      host: '127.0.0.1',
      port: 1,
      maxRetriesPerRequest: null,
      retryStrategy: (): null => null,
    };
    const queue = new Queue('unreachable', { connection, prefix: PREFIX });
    closers.push(() => queue.close().catch(() => undefined));
    const { watcher } = await watcherWith();
    closers.push(() => watcher.onModuleDestroy());
    vi.spyOn(
      (watcher as unknown as { logger: { error: () => void } }).logger,
      'error',
    ).mockImplementation(() => undefined);

    await watcher.setupBullMQQueue(queue);

    const status = watcher.watcherStatus();
    expect(status.state).toBe('waiting');
    expect(status.reason).toContain('setupBullMQQueue() could not open the QueueEvents');
    expect(status.reason).not.toContain('127.0.0.1');
  });
});
