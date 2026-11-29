/**
 * The startup report warns about a Redis that is down, and only then.
 *
 * NestLens prints its "recording nothing" warning once, at the end of
 * bootstrap. A healthy Redis is still making its first connection then: right
 * after `await setupBullMQQueue(queue)` the QueueEvents is connecting, and a
 * new ioredis client says `connecting` for a while. Those were reported as
 * `waiting`, so a healthy application started with a warning about job and
 * redis. Only a connection that has failed — an error seen, ioredis
 * reconnecting — is a fault; a first connection, and a lazyConnect client
 * before its first command, are not.
 *
 * Through the real report: NestLensModule, WatcherStatusService, a real
 * ioredis client and a real BullMQ queue. The healthy case needs `REDIS_URL`
 * (database 13); the unreachable one runs everywhere.
 *
 * Following AAA (Arrange-Act-Assert).
 */
import { describe, it, expect, afterEach, vi } from 'vitest';
import { Inject, Injectable, Logger, Module, OnModuleInit } from '@nestjs/common';
import { Test, TestingModule } from '@nestjs/testing';
import Redis, { type RedisOptions } from 'ioredis';
import { Queue } from 'bullmq';
import { NestLensModule } from '../../nestlens.module';
import { withDatabase } from '../../core/storage/redis-url';
import { JobWatcher } from '../../watchers/job.watcher';
import { NESTLENS_REDIS_CLIENT } from '../../watchers/redis.watcher';
import { WatcherStatusService } from '../../watchers/watcher-status.service';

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

const boot = async (
  client: Redis,
  queue: Queue,
): Promise<{ warnings: string[]; statuses: Record<string, { state: string; reason: string }> }> => {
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
    // The rest off: the report would name query and log, which this is not about.
    imports: [
      NestLensModule.forRoot({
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
  vi.spyOn(Logger.prototype, 'warn').mockImplementation(function (this: Logger, message: unknown) {
    warnings.push(String(message));
  });
  vi.spyOn(Logger.prototype, 'error').mockImplementation(() => undefined);

  moduleRef = await Test.createTestingModule({ imports: [AppModule] }).compile();
  await moduleRef.init();

  const statuses = Object.fromEntries(
    moduleRef
      .get(WatcherStatusService)
      .statuses()
      .map((s) => [s.type, { state: s.state, reason: s.reason }]),
  );
  return { warnings: warnings.filter((w) => w.includes('recording nothing')), statuses };
};

const unreachable: RedisOptions = { host: '127.0.0.1', port: 1 };

describe.skipIf(!REDIS_URL)('with a healthy Redis', () => {
  it('starts with no warning about job or redis', async () => {
    const url = withDatabase(REDIS_URL as string, 13);
    const client = new Redis(url);
    const queue = new Queue('startup-healthy', {
      connection: { url },
      prefix: 'nestlens-startup-test',
    });
    closers.push(() => client.quit());
    closers.push(async () => {
      await queue.obliterate({ force: true });
      await queue.close();
    });

    const { warnings, statuses } = await boot(client, queue);

    expect(warnings).toEqual([]);
    expect(statuses.job.state).toBe('recording');
    expect(statuses.redis.state).toBe('recording');
  });

  it('calls a lazyConnect client recording, as its first command connects it', async () => {
    const url = withDatabase(REDIS_URL as string, 13);
    const client = new Redis(url, { lazyConnect: true });
    const queue = new Queue('startup-lazy', {
      connection: { url },
      prefix: 'nestlens-startup-test',
    });
    closers.push(async () => client.disconnect());
    closers.push(async () => {
      await queue.obliterate({ force: true });
      await queue.close();
    });

    const { warnings, statuses } = await boot(client, queue);

    expect(warnings).toEqual([]);
    expect(statuses.redis).toMatchObject({ state: 'recording' });
    expect(statuses.redis.reason).toContain('its first command connects it');
  });
});

describe('with an unreachable Redis', () => {
  it('warns about job and redis, without the address', async () => {
    const client = new Redis(unreachable);
    client.on('error', () => undefined);
    const queue = new Queue('startup-unreachable', { connection: unreachable });
    queue.on('error', () => undefined);
    closers.push(async () => client.disconnect());
    closers.push(() => queue.close());

    const { warnings } = await boot(client, queue);

    expect(warnings).toHaveLength(1);
    expect(warnings[0]).toContain('watchers.job');
    expect(warnings[0]).toContain('watchers.redis');
    expect(warnings[0]).not.toContain('127.0.0.1');
  });
});
