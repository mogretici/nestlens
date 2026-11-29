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
import { createConnection, createServer, type Server } from 'net';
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

/** A TCP proxy to Redis that holds each connection for `delayMs` first. */
const slowProxy = async (
  target: URL,
  delayMs: number,
): Promise<{ port: number; server: Server }> => {
  const server = createServer((client) => {
    client.pause();
    const timer = setTimeout(() => {
      const upstream = createConnection(Number(target.port || 6379), target.hostname);
      client.pipe(upstream).pipe(client);
      client.resume();
      client.on('close', () => upstream.destroy());
      upstream.on('close', () => client.destroy());
      upstream.on('error', () => client.destroy());
    }, delayMs);
    client.on('error', () => clearTimeout(timer));
    client.on('close', () => clearTimeout(timer));
  });
  await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve));
  return { port: (server.address() as { port: number }).port, server };
};

describe.skipIf(!REDIS_URL)('setupBullMQQueue with a Redis slower than its bound', () => {
  // Redis answers after the second setup waits for where the stream ends. The
  // QueueEvents used to start from `$` then, and a job added straight after
  // setup — before that first read reached Redis — was missed.
  it('still records a job added straight after setup', async () => {
    const target = new URL(withDatabase(REDIS_URL as string, 13));
    const proxy = await slowProxy(target, 1_500);
    closers.push(
      () =>
        new Promise<void>((resolve) => {
          proxy.server.close(() => resolve());
        }),
    );
    const slow = { host: '127.0.0.1', port: proxy.port, db: 13 };
    const direct = { url: target.toString() };
    const queue = new Queue('slow-start', { connection: slow, prefix: PREFIX });
    closers.push(async () => {
      await queue.obliterate({ force: true });
      await queue.close();
    });
    const { watcher, collector } = await watcherWith();
    closers.push(() => watcher.onModuleDestroy());

    const started = Date.now();
    await watcher.setupBullMQQueue(queue);
    expect(Date.now() - started).toBeLessThan(1_500);
    await queue.add('right-after-setup', {});

    const worker = new Worker('slow-start', async () => 'done', {
      connection: direct,
      prefix: PREFIX,
    });
    closers.push(() => worker.close());

    await vi.waitFor(
      () => expect(statusesOf(collector, 'right-after-setup')).toContain('completed'),
      { timeout: 10_000, interval: 50 },
    );
    expect(statusesOf(collector, 'right-after-setup')).toEqual(
      expect.arrayContaining(['waiting', 'active', 'completed']),
    );
  });
});

/** A pass-through proxy to Redis that can drop every connection and come back. */
const blippingProxy = async (
  target: URL,
): Promise<{ port: number; drop: () => Promise<void>; restore: () => Promise<void> }> => {
  const sockets = new Set<import('net').Socket>();
  const server = createServer((client) => {
    const upstream = createConnection(Number(target.port || 6379), target.hostname);
    for (const socket of [client, upstream]) {
      sockets.add(socket);
      socket.on('error', () => socket.destroy());
      socket.on('close', () => sockets.delete(socket));
    }
    client.pipe(upstream).pipe(client);
    client.on('close', () => upstream.destroy());
    upstream.on('close', () => client.destroy());
  });
  await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve));
  const port = (server.address() as { port: number }).port;
  return {
    port,
    drop: () =>
      new Promise<void>((resolve) => {
        server.close(() => resolve());
        for (const socket of sockets) socket.destroy();
      }),
    restore: () => new Promise<void>((resolve) => server.listen(port, '127.0.0.1', resolve)),
  };
};

describe.skipIf(!REDIS_URL)('setupBullMQQueue through a Redis that blips', () => {
  // A QueueEvents error marked the queue failing, and nothing cleared it when
  // the connection came back: after one blip the queue was named "not
  // recorded" for good.
  it('names the queue while Redis is gone, and stops once it is back', async () => {
    const target = new URL(withDatabase(REDIS_URL as string, 13));
    const proxy = await blippingProxy(target);
    const queue = new Queue('blip', {
      connection: { host: '127.0.0.1', port: proxy.port, db: 13 },
      prefix: PREFIX,
    });
    queue.on('error', () => undefined);
    closers.push(async () => {
      await queue.obliterate({ force: true });
      await queue.close();
    });
    const { watcher } = await watcherWith();
    closers.push(() => watcher.onModuleDestroy());
    const logger = (watcher as unknown as { logger: Record<string, () => void> }).logger;
    vi.spyOn(logger, 'warn').mockImplementation(() => undefined);

    await watcher.setupBullMQQueue(queue);
    await vi.waitFor(() =>
      expect(watcher.watcherStatus().reason).toBe('Recording the queues it was handed.'),
    );

    await proxy.drop();
    await vi.waitFor(() => expect(watcher.watcherStatus().reason).toContain('blip'), {
      timeout: 5_000,
    });

    await proxy.restore();
    await vi.waitFor(
      () => expect(watcher.watcherStatus().reason).toBe('Recording the queues it was handed.'),
      { timeout: 10_000 },
    );
  });

  // Called while setupBullMQQueue() itself is still waiting its second for
  // Redis's answer, not after: the close was read after that wait, and missed.
  it('does not open a QueueEvents when the caller closed them during setup', async () => {
    const target = new URL(withDatabase(REDIS_URL as string, 13));
    const proxy = await slowProxy(target, 1_500);
    closers.push(() => new Promise<void>((resolve) => proxy.server.close(() => resolve())));
    const queue = new Queue('closed-during-setup', {
      connection: { host: '127.0.0.1', port: proxy.port, db: 13 },
      prefix: PREFIX,
    });
    closers.push(async () => {
      await queue.obliterate({ force: true });
      await queue.close();
    });
    const { watcher } = await watcherWith();
    closers.push(() => watcher.onModuleDestroy());

    const setup = watcher.setupBullMQQueue(queue);
    await new Promise((resolve) => setTimeout(resolve, 300));
    await watcher.closeQueueEvents();
    await setup;
    await new Promise((resolve) => setTimeout(resolve, 2_500));

    expect((watcher as unknown as { managedQueueEvents: unknown[] }).managedQueueEvents).toEqual(
      [],
    );
    expect(watcher.watcherStatus().reason).not.toContain('closed-during-setup');
  });

  // closeQueueEvents() is the caller's to call; a QueueEvents still waiting
  // for Redis's answer was opened after it all the same.
  it('does not open a QueueEvents after the caller closed them', async () => {
    const target = new URL(withDatabase(REDIS_URL as string, 13));
    const proxy = await slowProxy(target, 1_500);
    closers.push(() => new Promise<void>((resolve) => proxy.server.close(() => resolve())));
    const queue = new Queue('closed-early', {
      connection: { host: '127.0.0.1', port: proxy.port, db: 13 },
      prefix: PREFIX,
    });
    closers.push(async () => {
      await queue.obliterate({ force: true });
      await queue.close();
    });
    const { watcher } = await watcherWith();
    closers.push(() => watcher.onModuleDestroy());

    await watcher.setupBullMQQueue(queue);
    await watcher.closeQueueEvents();
    await new Promise((resolve) => setTimeout(resolve, 2_500));

    expect((watcher as unknown as { managedQueueEvents: unknown[] }).managedQueueEvents).toEqual(
      [],
    );
    expect(watcher.watcherStatus().reason).not.toContain('closed-early');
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
  it('resolves promptly with the default retry strategy, and says Redis does not answer', async () => {
    const queue = new Queue('unreachable', { connection: { host: '127.0.0.1', port: 1 } });
    queue.on('error', () => undefined);
    closers.push(() => queue.close());
    const { watcher } = await watcherWith();
    closers.push(() => watcher.onModuleDestroy());
    silenced(watcher);

    const started = Date.now();
    await watcher.setupBullMQQueue(queue);

    expect(Date.now() - started).toBeLessThan(3_000);
    const status = watcher.watcherStatus();
    expect(status.state).toBe('waiting');
    expect(status.reason).toContain('unreachable');
    expect(status.reason).toContain('no answer from Redis');
    expect(status.reason).not.toContain('127.0.0.1');
  });

  // Each setup waits up to a second for Redis. Awaited one after another, as
  // an application registers its queues, that was a second per queue with
  // Redis down (two queues, 2001 ms); queues on one Redis now share it.
  it.each(['one after another', 'together'])(
    'sets up three queues on an unreachable Redis in about a second, %s',
    async (how) => {
      const queues = ['one', 'two', 'three'].map((name) => {
        const queue = new Queue(name, { connection: { host: '127.0.0.1', port: 1 } });
        queue.on('error', () => undefined);
        closers.push(() => queue.close());
        return queue;
      });
      const { watcher } = await watcherWith();
      closers.push(() => watcher.onModuleDestroy());
      silenced(watcher);

      const started = Date.now();
      if (how === 'together') {
        await Promise.all(queues.map((queue) => watcher.setupBullMQQueue(queue)));
      } else {
        for (const queue of queues) await watcher.setupBullMQQueue(queue);
      }
      const took = Date.now() - started;

      expect(took).toBeLessThan(1_500);
      expect(watcher.watcherStatus().reason).toContain('3 queue(s)');
    },
  );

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
