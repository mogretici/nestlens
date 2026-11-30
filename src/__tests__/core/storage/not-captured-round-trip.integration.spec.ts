/**
 * What a watcher's configuration kept out of an entry reaches the dashboard.
 *
 * `notCaptured` is how an entry says "the response was not recorded because
 * `watchers.graphql.captureResponse` is off" rather than showing nothing. It
 * crosses the collector's masking and a storage driver on the way: a masking
 * term that merely contains its name, or the name of a field it lists, must
 * not turn it into the mask, and every driver must hand it back as it was
 * written.
 */
import { describe, it, expect, beforeAll, afterAll, vi } from 'vitest';
import { mkdtempSync, rmSync } from 'fs';
import { tmpdir } from 'os';
import { join } from 'path';
import { CollectorService } from '../../../core/collector.service';
import { DataMaskerService } from '../../../core/data-masker.service';
import { NestLensConfig } from '../../../nestlens.config';
import { MemoryStorage } from '../../../core/storage/memory.storage';
import { RedisStorage } from '../../../core/storage/redis.storage';
import { SqliteStorage } from '../../../core/storage/sqlite.storage';
import { StorageInterface } from '../../../core/storage/storage.interface';
import { GraphQLPayload, RequestEntry } from '../../../types';

const REDIS_URL = process.env.REDIS_URL;

/**
 * One case per driver. Redis's is skipped, and reported as skipped, unless
 * `REDIS_URL` names one; it used to pass without checking anything.
 */
const eachDriver = (title: string, run: (name: string) => Promise<void>): void => {
  it.each(['memory', 'sqlite'])(title, run);
  it.skipIf(!REDIS_URL)(title.replace('%s', 'redis'), () => run('redis'));
};

const KEPT_OUT: GraphQLPayload['notCaptured'] = [
  { field: 'responseData', option: 'watchers.graphql.captureResponse' },
  { field: 'headers', option: 'watchers.graphql.captureHeaders' },
];

/**
 * Terms a reader could plausibly configure, each containing a name the
 * marker carries without being it: the list's own, and the fields it names.
 */
const HOSTILE_TERMS = ['captured', 'response', 'headers', 'session', 'body'];

describe('the fields an entry lists as not captured', () => {
  vi.setConfig({ testTimeout: 60_000, hookTimeout: 60_000 });

  let workspace: string;
  let backends: { name: string; storage: StorageInterface }[];

  beforeAll(async () => {
    workspace = mkdtempSync(join(tmpdir(), 'nestlens-not-captured-'));

    const memory = new MemoryStorage();
    await memory.initialize();
    const sqlite = new SqliteStorage(join(workspace, 'not-captured.db'), 10_000);
    await sqlite.initialize();
    backends = [
      { name: 'memory', storage: memory },
      { name: 'sqlite', storage: sqlite },
    ];

    if (REDIS_URL) {
      const url = new URL(REDIS_URL);
      const redis = new RedisStorage({
        host: url.hostname,
        port: Number(url.port || 6379),
        db: 13,
        keyPrefix: 'nestlens-not-captured-test:',
      });

      // Named, so it has to answer: a Redis that cannot be reached fails the
      // suite rather than leaving its cases passing with nothing checked.
      await redis.initialize();
      await redis.clear();
      backends.push({ name: 'redis', storage: redis });
    }
  });

  afterAll(async () => {
    for (const { storage } of backends) {
      if (storage instanceof RedisStorage) await storage.clear();
      await storage.close();
    }
    rmSync(workspace, { recursive: true, force: true });
  });

  const backendNamed = (name: string): { name: string; storage: StorageInterface } => {
    const backend = backends.find((candidate) => candidate.name === name);
    if (!backend) throw new Error(`no ${name} backend was opened`);
    return backend;
  };

  const collectorFor = (storage: StorageInterface): CollectorService =>
    new CollectorService(
      storage,
      {} as NestLensConfig,
      new DataMaskerService({
        sensitiveParams: HOSTILE_TERMS,
        sensitiveHeaders: HOSTILE_TERMS,
      }),
    );

  eachDriver(
    '%s hands them back as written, through masking terms that contain their names',
    async (name) => {
      const backend = backendNamed(name);
      await backend.storage.clear();
      const collector = collectorFor(backend.storage);

      const payload: GraphQLPayload = {
        operationType: 'query',
        query: '{ hello }',
        queryHash: 'h',
        duration: 1,
        statusCode: 200,
        hasErrors: false,
        notCaptured: KEPT_OUT,
      };
      await collector.collect('graphql', payload);
      await collector.flush();

      const [stored] = await backend.storage.find({ type: 'graphql' });

      expect((stored.payload as GraphQLPayload).notCaptured).toEqual(KEPT_OUT);
      await collector.onModuleDestroy();
    },
  );

  eachDriver('%s hands back a response recorded as null as null, not as absent', async (name) => {
    const backend = backendNamed(name);
    await backend.storage.clear();
    // The default terms: `response` would rightly mask `responseData` itself.
    const collector = new CollectorService(
      backend.storage,
      {} as NestLensConfig,
      new DataMaskerService({}),
    );

    await collector.collect('graphql', {
      operationType: 'query',
      query: '{ boom }',
      queryHash: 'h',
      duration: 1,
      statusCode: 200,
      hasErrors: true,
      responseData: null,
    });
    await collector.flush();

    const [stored] = await backend.storage.find({ type: 'graphql' });

    expect(stored.payload).toHaveProperty('responseData', null);
    await collector.onModuleDestroy();
  });

  eachDriver('%s keeps them on a request, next to the fields that were recorded', async (name) => {
    const backend = backendNamed(name);
    await backend.storage.clear();
    const collector = collectorFor(backend.storage);

    const notCaptured: RequestEntry['payload']['notCaptured'] = [
      { field: 'body', option: 'watchers.request.captureBody' },
      { field: 'session', option: 'watchers.request.captureSession' },
    ];
    await collector.collect('request', {
      method: 'POST',
      url: '/orders',
      path: '/orders',
      query: {},
      params: {},
      statusCode: 201,
      duration: 2,
      notCaptured,
    });
    await collector.flush();

    const [stored] = await backend.storage.find({ type: 'request' });

    expect((stored as RequestEntry).payload.notCaptured).toEqual(notCaptured);
    await collector.onModuleDestroy();
  });
});
