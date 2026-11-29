/**
 * The startup report waits for Redis to settle, and a Redis lost later is
 * said once.
 *
 * The report printed once, at the end of bootstrap — when a Redis client and
 * a queue's QueueEvents are still making their first connection, which is not
 * a fault and so read as recording. A Redis that was down at boot was then
 * missed: by the time it had failed, the report was out. The report now waits
 * — after bootstrap, never holding it, at most two seconds — for every watcher
 * still making a first connection to connect or fail, then prints once. A
 * watcher that starts recording nothing after that, for a connection, says so
 * once, and once more when it recovers.
 *
 * Real ioredis and BullMQ. The healthy and lost-after-boot cases need
 * `REDIS_URL` (database 13); the down-at-boot cases run everywhere.
 *
 * Following AAA (Arrange-Act-Assert).
 */
import { describe, it, expect, afterEach, vi } from 'vitest';
import { createConnection, createServer, type Socket } from 'net';
import { Inject, Injectable, Logger, Module, OnModuleInit } from '@nestjs/common';
import { Test, TestingModule } from '@nestjs/testing';
import Redis, { type RedisOptions } from 'ioredis';
import { Queue } from 'bullmq';
import { NestLensModule } from '../../nestlens.module';
import { withDatabase } from '../../core/storage/redis-url';
import { JobWatcher } from '../../watchers/job.watcher';
import { NESTLENS_REDIS_CLIENT } from '../../watchers/redis.watcher';

vi.setConfig({ testTimeout: 20_000, hookTimeout: 20_000 });

const REDIS_URL = process.env.REDIS_URL;
const QUEUE = Symbol('QUEUE');

let moduleRef: TestingModule | undefined;
const closers: (() => Promise<unknown>)[] = [];

afterEach(async () => {
  await moduleRef?.close();
  moduleRef = undefined;
  for (const close of closers.splice(0).reverse()) await close();
  vi.restoreAllMocks();
});

interface Booted {
  warnings: string[];
  logs: string[];
  bootMs: number;
}

const boot = async (client: Redis, queue: Queue, enabled = true): Promise<Booted> => {
  @Injectable()
  class QueueRegistrar implements OnModuleInit {
    constructor(
      @Inject(QUEUE) private readonly queue: Queue,
      private readonly jobWatcher: JobWatcher,
    ) {}

    async onModuleInit(): Promise<void> {
      await this.jobWatcher.setupBullMQQueue(this.queue);
    }
  }

  @Module({
    imports: [
      NestLensModule.forRoot({
        enabled,
        watchers: { job: true, redis: true, query: false, log: false },
      }),
    ],
    providers: [
      { provide: NESTLENS_REDIS_CLIENT, useValue: client },
      { provide: QUEUE, useValue: queue },
      QueueRegistrar,
    ],
  })
  class AppModule {}

  const warnings: string[] = [];
  const logs: string[] = [];
  vi.spyOn(Logger.prototype, 'warn').mockImplementation((message: unknown) => {
    warnings.push(String(message));
  });
  vi.spyOn(Logger.prototype, 'log').mockImplementation((message: unknown) => {
    logs.push(String(message));
  });
  vi.spyOn(Logger.prototype, 'error').mockImplementation(() => undefined);

  const started = Date.now();
  moduleRef = await Test.createTestingModule({ imports: [AppModule] }).compile();
  await moduleRef.init();
  return { warnings, logs, bootMs: Date.now() - started };
};

const startupWarnings = (booted: Booted): string[] =>
  booted.warnings.filter((w) => w.includes('recording nothing, so'));

const settle = (ms: number): Promise<void> => new Promise((resolve) => setTimeout(resolve, ms));

describe('a Redis that is down at boot', () => {
  it.each<[string, RedisOptions]>([
    ['refuses connections', { host: '127.0.0.1', port: 1 }],
    ['drops packets', { host: '10.255.255.1', port: 6379, connectTimeout: 150 }],
  ])('is listed in the startup warning when it %s, without the address', async (_how, options) => {
    const client = new Redis({ ...options, retryStrategy: () => 100 });
    client.on('error', () => undefined);
    const queue = new Queue('down-at-boot', { connection: options });
    queue.on('error', () => undefined);
    closers.push(async () => client.disconnect());
    closers.push(() => queue.close());

    const booted = await boot(client, queue);
    await settle(2_500);

    const [warning, ...more] = startupWarnings(booted);
    expect(more).toEqual([]);
    expect(warning).toContain('watchers.redis');
    expect(warning).toContain('watchers.job');
    expect(warning).not.toContain(String(options.host));
  });

  // A client whose first attempt has neither connected nor failed when the
  // bootstrap ends — connectTimeout longer than the bootstrap — read as a
  // first connection, not a fault, and the report missed it.
  it('lists a Redis still making its first connection when the report has waited, without holding the bootstrap', async () => {
    const client = new Redis({ host: '10.255.255.1', port: 6379, connectTimeout: 5_000 });
    client.on('error', () => undefined);
    const queue = new Queue('boot-time', { connection: { host: '127.0.0.1', port: 1 } });
    queue.on('error', () => undefined);
    closers.push(async () => client.disconnect());
    closers.push(() => queue.close());

    const booted = await boot(client, queue);

    // setupBullMQQueue's own one-second bound, and nothing for the report.
    expect(booted.bootMs).toBeLessThan(1_600);
    await settle(2_500);
    const [warning, ...more] = startupWarnings(booted);
    expect(more).toEqual([]);
    expect(warning).toContain('watchers.redis');
    expect(warning).toContain('watchers.job');
    expect(warning).not.toContain('10.255.255.1');
  });

  it('says nothing when NestLens is switched off', async () => {
    const client = new Redis({ host: '127.0.0.1', port: 1, lazyConnect: true });
    const queue = new Queue('disabled', { connection: { host: '127.0.0.1', port: 1 } });
    queue.on('error', () => undefined);
    closers.push(async () => client.disconnect());
    closers.push(() => queue.close());

    const booted = await boot(client, queue, false);
    await settle(2_500);

    expect(startupWarnings(booted)).toEqual([]);
  });
});

/** A pass-through proxy to Redis that can drop every connection and come back. */
const proxyTo = async (
  target: URL,
): Promise<{ port: number; drop: () => Promise<void>; restore: () => Promise<void> }> => {
  const sockets = new Set<Socket>();
  const server = createServer((client) => {
    const upstream = createConnection(Number(target.port || 6379), target.hostname);
    for (const socket of [client, upstream]) {
      sockets.add(socket);
      socket.on('error', () => socket.destroy());
      socket.on('close', () => sockets.delete(socket));
    }
    client.pipe(upstream).pipe(client);
  });
  await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve));
  const port = (server.address() as { port: number }).port;
  closers.push(() => new Promise<void>((resolve) => server.close(() => resolve())));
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

describe.skipIf(!REDIS_URL)('a healthy Redis', () => {
  it('starts with no warning, even once the report has waited', async () => {
    const url = withDatabase(REDIS_URL as string, 13);
    const client = new Redis(url);
    const queue = new Queue('healthy', { connection: { url }, prefix: 'nestlens-settle-test' });
    closers.push(() => client.quit());
    closers.push(async () => {
      await queue.obliterate({ force: true });
      await queue.close();
    });

    const booted = await boot(client, queue);
    await settle(2_500);

    expect(startupWarnings(booted)).toEqual([]);
    expect(booted.bootMs).toBeLessThan(1_000);
  });

  it('says once that Redis was lost after boot, and once that it is back', async () => {
    const target = new URL(withDatabase(REDIS_URL as string, 13));
    const proxy = await proxyTo(target);
    const client = new Redis({
      host: '127.0.0.1',
      port: proxy.port,
      db: 13,
      retryStrategy: () => 100,
    });
    client.on('error', () => undefined);
    const queue = new Queue('lost', {
      connection: { host: '127.0.0.1', port: proxy.port, db: 13 },
      prefix: 'nestlens-settle-test',
    });
    queue.on('error', () => undefined);
    closers.push(async () => client.disconnect());
    closers.push(async () => {
      await queue.obliterate({ force: true }).catch(() => undefined);
      await queue.close();
    });

    const booted = await boot(client, queue);
    await settle(2_500);
    expect(startupWarnings(booted)).toEqual([]);

    await proxy.drop();
    await settle(3_000);
    const lost = booted.warnings.filter((w) => w.includes('watchers.redis') && w.includes('now'));
    expect(lost).toHaveLength(1);
    expect(lost[0]).not.toContain(String(proxy.port));

    await proxy.restore();
    await settle(3_000);
    expect(
      booted.logs.filter((l) => l.includes('watchers.redis') && l.includes('again')),
    ).toHaveLength(1);
    expect(
      booted.warnings.filter((w) => w.includes('watchers.redis') && w.includes('now')),
    ).toHaveLength(1);
  });
});
