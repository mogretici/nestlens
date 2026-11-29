import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { Test } from '@nestjs/testing';
import type { INestApplication } from '@nestjs/common';
import request from 'supertest';
import type { App } from 'supertest/types';
import { NestLensLogger } from 'nestlens';
import { AppModule } from './../src/app.module';
import { redisUrl } from './../src/redis/redis-url';

const API = '/nestlens/__nestlens__/api';
const ADMIN = '1';
const MEMBER = '2';
const NO_PHONE = '3';

const WITH_REDIS = redisUrl() !== undefined;

/** The watchers whose integration needs no more than this process. */
const IN_PROCESS = [
  'request',
  'exception',
  'log',
  'query',
  'model',
  'cache',
  'event',
  'schedule',
  'mail',
  'http-client',
  'notification',
  'gate',
  'batch',
  'dump',
  'command',
  'view',
  'graphql',
] as const;

const NEEDS_REDIS = ['job', 'redis'] as const;

interface WatcherStatus {
  type: string;
  state: string;
  reason: string;
}

interface Entry<P = Record<string, unknown>> {
  type: string;
  payload: P;
}

/**
 * The example application, booted the way `main.ts` boots it and driven over
 * HTTP, recording through the integrations its modules wire — not through
 * anything that writes an entry itself.
 */
describe('the example application', () => {
  let app: INestApplication<App>;

  const http = (): ReturnType<typeof request> => request(app.getHttpServer());

  const entries = async <P = Record<string, unknown>>(
    type: string,
  ): Promise<Entry<P>[]> => {
    const response = await http()
      .get(`${API}/entries`)
      .query({ type, limit: 1000 });
    expect(response.status).toBe(200);
    return (response.body as { data: Entry<P>[] }).data;
  };

  /** Entries of a type once one matches, for what is recorded after a response. */
  const eventually = async <P = Record<string, unknown>>(
    type: string,
    matches: (entry: Entry<P>) => boolean = () => true,
    timeoutMs = 10_000,
  ): Promise<Entry<P>[]> => {
    const deadline = Date.now() + timeoutMs;
    for (;;) {
      const found = await entries<P>(type);
      if (found.some(matches) || Date.now() > deadline) return found;
      await new Promise((resolve) => setTimeout(resolve, 100));
    }
  };

  beforeAll(async () => {
    const moduleFixture = await Test.createTestingModule({
      imports: [AppModule],
    }).compile();

    app = moduleFixture.createNestApplication({ bufferLogs: true });
    app.useLogger(app.get(NestLensLogger));
    // A real port: the HTTP client calls this application's own warehouse API
    // and webhook receiver, so it has to be listening.
    await app.listen(0, '127.0.0.1');

    await drive();
  }, 30_000);

  afterAll(async () => {
    await app?.close();
  });

  /** What `test-requests.sh` does, cut to one of each kind. */
  const drive = async (): Promise<void> => {
    await http().get('/').expect(200);
    await http()
      .post('/users')
      .send({ name: 'E2E', email: `e2e-${Date.now()}@example.com` })
      .expect(201);
    await http()
      .post('/users')
      .send({ name: 'Taken', email: 'alice@example.com' })
      .expect(409);
    await http().get('/users/1').expect(200);
    await http().get('/users/1').expect(200);
    await http().delete('/admin/cache').set('x-user-id', MEMBER).expect(403);

    await http().get('/products/1').expect(200);
    await http().get('/products/1/stock').expect(200);
    await http().get('/products/999/stock').expect(404);
    await http()
      .post('/products/import')
      .send({
        rows: [
          { name: `Bracket ${Date.now()}`, price: 3, stock: 5 },
          { name: '', price: 1, stock: 1 },
        ],
      })
      .expect(201);
    await http()
      .post('/products/import')
      .send({ rows: [{ name: 'Free', price: 0, stock: 1 }] })
      .expect(201);

    const placed = await http()
      .post('/orders')
      .set('x-user-id', MEMBER)
      .send({ productIds: [1, 2] })
      .expect(201);
    const shipped = (placed.body as { id: number }).id;
    await http()
      .post(`/orders/${shipped}/ship`)
      .set('x-user-id', ADMIN)
      .expect(201);
    await http()
      .post(`/orders/${shipped}/ship`)
      .set('x-user-id', ADMIN)
      .expect(409);

    const forCharlie = await http()
      .post('/orders')
      .set('x-user-id', NO_PHONE)
      .send({ productIds: [3] })
      .expect(201);
    await http()
      .post(`/orders/${(forCharlie.body as { id: number }).id}/cancel`)
      .set('x-user-id', NO_PHONE)
      .expect(201);

    await http().get('/orders/1/receipt').expect(200);
    await http().get('/orders/1/receipt?format=pdf').expect(404);

    await http()
      .get('/reports/exports/users')
      .set('x-user-id', ADMIN)
      .expect(200);
    await http()
      .get('/reports/exports/secrets')
      .set('x-user-id', ADMIN)
      .expect(404);
    await http().post('/reports/backup').set('x-user-id', ADMIN).expect(201);
    await http()
      .post('/reports/sales/run')
      .set('x-user-id', ADMIN)
      .send({ failOnPurpose: true })
      .expect(201);

    await http()
      .post('/graphql')
      .send({ query: '{ orders { id items { product { name } } } }' })
      .expect(200);
  };

  it('answers on its root', async () => {
    await http().get('/').expect(200).expect('Hello World!');
  });

  it('has every watcher recording that its environment allows', async () => {
    const response = await http().get(`${API}/watchers`).expect(200);
    const states = Object.fromEntries(
      (response.body as { data: WatcherStatus[] }).data.map((w) => [
        w.type,
        w.state,
      ]),
    );

    for (const type of IN_PROCESS) expect(states[type], type).toBe('recording');
    for (const type of NEEDS_REDIS) {
      expect(states[type], type).toBe(WITH_REDIS ? 'recording' : 'waiting');
    }
  });

  it.each(IN_PROCESS)('records %s entries from the traffic', async (type) => {
    expect(await eventually(type)).not.toEqual([]);
  });

  it('records the SQL TypeORM ran, with its parameters', async () => {
    const queries = await entries<{ query: string; parameters?: unknown[] }>(
      'query',
    );

    expect(
      queries.some(
        ({ payload }) =>
          payload.query.startsWith('INSERT INTO "orders"') &&
          Array.isArray(payload.parameters),
      ),
    ).toBe(true);
  });

  it('records a cache miss and then a hit for the same key', async () => {
    const cache = await entries<{
      operation: string;
      key: string;
      hit?: boolean;
    }>('cache');
    const user1 = cache.filter(
      ({ payload }) => payload.operation === 'get' && payload.key === 'user:1',
    );

    expect(user1.map(({ payload }) => payload.hit)).toEqual(
      expect.arrayContaining([true, false]),
    );
  });

  it('records each outcome where the application produced one', async () => {
    const outcome = async (
      type: string,
      field: string,
      value: unknown,
    ): Promise<boolean> =>
      (await eventually(type, (e) => e.payload[field] === value)).some(
        (e) => e.payload[field] === value,
      );

    expect(await outcome('command', 'status', 'failed'), 'command').toBe(true);
    expect(await outcome('gate', 'allowed', false), 'gate').toBe(true);
    expect(await outcome('notification', 'status', 'failed'), 'sms').toBe(true);
    expect(await outcome('http-client', 'statusCode', 404), 'http').toBe(true);
    expect(await outcome('view', 'status', 'error'), 'view').toBe(true);
    expect(await outcome('dump', 'status', 'failed'), 'dump').toBe(true);
    expect(await outcome('schedule', 'status', 'failed'), 'schedule').toBe(
      true,
    );
    expect(await outcome('exception', 'name', 'ConflictException')).toBe(true);
  });

  it('points out the N+1 in orders { items { product } }', async () => {
    const operations = await entries<{
      potentialN1?: { field: string; parentType: string }[];
    }>('graphql');

    expect(
      operations.some(({ payload }) =>
        payload.potentialN1?.some(
          (n1) => n1.parentType === 'OrderItem' && n1.field === 'product',
        ),
      ),
    ).toBe(true);
  });

  // NestLens bug, found by this example: the batch watcher hard-codes
  // `completed` for a wrapped `process()` and reads `processed: 0` as "all of
  // them" (`r.processed || … || totalItems`). The batch documentation
  // promises `partial` and `failed`. When this starts passing, drop `.fails`.
  it.fails('records a partly and a wholly failed import as such', async () => {
    const statuses = (await entries<{ status: string }>('batch')).map(
      ({ payload }) => payload.status,
    );

    expect(statuses).toEqual(expect.arrayContaining(['partial', 'failed']));
  });

  describe.runIf(WITH_REDIS)('with REDIS_URL', () => {
    it('records the Redis commands of the product view counter', async () => {
      const commands = (
        await eventually<{ command: string }>('redis', (e) =>
          ['incr', 'lpush'].includes(e.payload.command),
        )
      ).map(({ payload }) => payload.command);

      expect(commands).toEqual(expect.arrayContaining(['incr', 'lpush']));
    });

    // NestLens bug, found by this example: `setupBullMQQueue()` reads the
    // connection from `queue.client`, which BullMQ 6 no longer has (it moved
    // behind `queue.backend`), and never passes the queue's prefix. Its
    // QueueEvents listens on localhost:6379, database 0, prefix `bull` — not
    // where this queue is — so nothing is recorded while the watcher reports
    // `recording`. When this starts passing, drop `.fails`.
    it.fails('records the invoice jobs an order queues', async () => {
      const jobs = await eventually<{ name: string }>(
        'job',
        (e) => e.payload.name === 'send-invoice',
        5_000,
      );

      expect(jobs.map(({ payload }) => payload.name)).toContain('send-invoice');
    });
  });
});
