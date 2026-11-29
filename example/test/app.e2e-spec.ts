import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { Test } from '@nestjs/testing';
import type { INestApplication } from '@nestjs/common';
import request from 'supertest';
import type { App } from 'supertest/types';
import { Transport } from '@nestjs/microservices';
import { CollectorService, NestLensLogger } from 'nestlens';
import { createServer } from 'node:net';
import { io } from 'socket.io-client';
import { AppModule } from './../src/app.module';
import Redis from 'ioredis';
import { redisUrl } from './../src/redis/redis-url';
import { QUEUE_PREFIX } from './../src/redis/redis-features.module';
import { microservicePort } from './../src/pricing/pricing.constants';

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
  'message',
  'websocket',
] as const;

const NEEDS_REDIS = ['job', 'redis'] as const;

interface WatcherStatus {
  type: string;
  state: string;
  reason: string;
}

interface Entry<P = Record<string, unknown>> {
  type: string;
  requestId?: string;
  payload: P;
}

interface MessagePayload {
  transport: string;
  pattern: string;
  kind: string;
  status: string;
  response?: { total?: number };
}

interface WebSocketPayload {
  event: string;
  gateway: string;
  adapter?: string;
  namespace?: string;
  status: string;
  response?: unknown;
}

interface ExceptionPayload {
  name: string;
  context?: string;
  origin?: { type: string; pattern: string; transport?: string };
}

/** A port nothing on 127.0.0.1 holds, for the pricing microservice. */
const freePort = (): Promise<number> =>
  new Promise((resolve, reject) => {
    const server = createServer();
    server.once('error', reject);
    server.listen(0, '127.0.0.1', () => {
      const { port } = server.address() as { port: number };
      server.close(() => resolve(port));
    });
  });

/**
 * The example application, booted the way `main.ts` boots it and driven over
 * HTTP, recording through the integrations its modules wire — not through
 * anything that writes an entry itself.
 */
describe('the example application', () => {
  let app: INestApplication<App>;
  let selfUrl: string;
  /** How many order lines there were when the N+1s ran, one product read each. */
  let orderLines = 0;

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
    process.env.MICROSERVICE_PORT = String(await freePort());

    const moduleFixture = await Test.createTestingModule({
      imports: [AppModule],
    }).compile();

    app = moduleFixture.createNestApplication({ bufferLogs: true });
    app.useLogger(app.get(NestLensLogger));
    // Hybrid, as `main.ts` connects it: the pricing microservice's handlers.
    app.connectMicroservice({
      transport: Transport.TCP,
      options: { host: '127.0.0.1', port: microservicePort() },
    });
    await app.startAllMicroservices();
    // A real port: the HTTP client calls this application's own warehouse API
    // and webhook receiver, so it has to be listening.
    await app.listen(0, '127.0.0.1');
    selfUrl = await app.getUrl();

    await drive();
  }, 30_000);

  afterAll(async () => {
    await app?.close();

    // The run's queue and cache keys, so a local Redis is left as it was found;
    // `KEY_PREFIX` starts with `QUEUE_PREFIX`, which covers both.
    const url = redisUrl();
    if (!url) return;
    const redis = new Redis(url);
    try {
      for (let cursor = '0'; ; ) {
        const [next, keys] = await redis.scan(
          cursor,
          'MATCH',
          `${QUEUE_PREFIX}*`,
          'COUNT',
          500,
        );
        if (keys.length > 0) await redis.del(...keys);
        cursor = next;
        if (cursor === '0') break;
      }
    } finally {
      redis.disconnect();
    }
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
    await http().get('/products/1/shipping').expect(200);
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

    // A guest order: no x-user-id.
    await http()
      .post('/orders')
      .send({ productIds: [2] })
      .expect(201);

    const forCharlie = await http()
      .post('/orders')
      .set('x-user-id', NO_PHONE)
      .send({ productIds: [3] })
      .expect(201);
    await http()
      .post(`/orders/${(forCharlie.body as { id: number }).id}/cancel`)
      .set('x-user-id', NO_PHONE)
      .expect(201);

    await http().get('/orders/1').expect(200);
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
    const lines = await http().get('/orders/lines').expect(200);
    orderLines = (lines.body as unknown[]).length;

    // The pricing microservice, over TCP through the app's own ClientProxy.
    await http().get('/pricing/1?quantity=2').expect(200);
    await http().get('/pricing/999').expect(404);

    // The stock gateway, over Socket.IO.
    const socket = io(`${selfUrl}/stock`, {
      transports: ['websocket'],
      forceNew: true,
    });
    try {
      await new Promise<void>((resolve, reject) => {
        socket.once('connect', () => resolve());
        socket.once('connect_error', reject);
      });
      await socket.emitWithAck('stock.watch', { productId: 1 });
      await new Promise<void>((resolve) => {
        socket.once('exception', () => resolve());
        socket.emit('stock.reserve', { productId: 1, quantity: 3 });
      });
    } finally {
      socket.close();
    }

    // Entries are buffered for up to a second; the tests read what is stored,
    // and the N+1 tags follow each save.
    await app.get(CollectorService).flush();
    await new Promise((resolve) => setTimeout(resolve, 50));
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

  it('records the pricing microservice: a quote, an event and a refusal', async () => {
    const messages = await eventually<MessagePayload>(
      'message',
      ({ payload }) => payload.pattern === 'pricing.viewed',
    );
    const quotes = messages.filter(
      ({ payload }) => payload.pattern === 'pricing.quote',
    );
    const answered = quotes.find(
      ({ payload }) => payload.status === 'completed',
    );
    const refused = quotes.find(({ payload }) => payload.status === 'failed');

    expect(answered?.payload).toMatchObject({
      transport: 'tcp',
      kind: 'request',
    });
    expect(answered?.payload.response?.total).toBeGreaterThan(0);
    expect(refused).toBeDefined();
    expect(
      messages.find(({ payload }) => payload.pattern === 'pricing.viewed')
        ?.payload.kind,
    ).toBe('event');

    const exceptions = await entries<ExceptionPayload>('exception');
    const thrown = exceptions.find(
      ({ payload }) => payload.origin?.pattern === 'pricing.quote',
    );
    expect(thrown?.payload).toMatchObject({
      name: 'RpcException',
      context: 'RPC',
      origin: { type: 'message', transport: 'tcp' },
    });
    expect(thrown?.requestId).toBe(refused?.requestId);

    // The query the quote ran belongs to the message, as one would to a request.
    const queries = await entries('query');
    expect(
      queries.some((query) => query.requestId === answered?.requestId),
    ).toBe(true);
  });

  it('records the stock gateway: an acknowledged watch and a refused reservation', async () => {
    const events = await eventually<WebSocketPayload>(
      'websocket',
      ({ payload }) => payload.event === 'stock.reserve',
    );
    const watched = events.find(
      ({ payload }) => payload.event === 'stock.watch',
    );
    const reserved = events.find(
      ({ payload }) => payload.event === 'stock.reserve',
    );

    expect(watched?.payload).toMatchObject({
      gateway: 'StockGateway',
      adapter: 'socket.io',
      namespace: '/stock',
      status: 'completed',
      response: { productId: 1 },
    });
    expect(reserved?.payload.status).toBe('failed');

    const exceptions = await entries<ExceptionPayload>('exception');
    const thrown = exceptions.find(
      ({ payload }) => payload.origin?.pattern === 'stock.reserve',
    );
    expect(thrown?.payload).toMatchObject({
      name: 'WsException',
      context: 'WebSocket',
      origin: { type: 'websocket' },
    });
    expect(thrown?.requestId).toBe(reserved?.requestId);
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

  it('records a global fetch with nothing handed over, and an HttpService call once', async () => {
    const calls = await eventually<{ path?: string; statusCode?: number }>(
      'http-client',
      (e) => e.payload.path === '/warehouse/shipping/1',
    );
    const at = (path: string): { path?: string; statusCode?: number }[] =>
      calls.map((e) => e.payload).filter((p) => p.path === path);

    expect(at('/warehouse/shipping/1')).toEqual([
      expect.objectContaining({ statusCode: 200 }),
    ]);
    // Through HttpService's interceptors and node:http's channel both: one entry.
    expect(at('/warehouse/stock/999')).toEqual([
      expect.objectContaining({ statusCode: 404 }),
    ]);
  });

  it('records the CQRS query and event buses, found with nothing handed over', async () => {
    const kinds = async (kind: string, name: string): Promise<boolean> =>
      (
        await eventually<{ kind?: string; name: string }>(
          'command',
          (e) => e.payload.kind === kind && e.payload.name === name,
        )
      ).some((e) => e.payload.kind === kind && e.payload.name === name);

    expect(await kinds('command', 'ShipOrderCommand')).toBe(true);
    expect(await kinds('query', 'GetOrderQuery')).toBe(true);
    expect(await kinds('event', 'OrderShippedEvent')).toBe(true);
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

  it("records what the orders resolvers did under the operation's request", async () => {
    // Apollo gave each operation an id of its own, while the queries and log
    // lines its resolvers wrote carried the HTTP request's: none of them could
    // be found from the operation.
    const operation = (
      await entries<{ operationType?: string; query?: string }>('graphql')
    ).find(({ payload }) =>
      payload.query?.includes('items { product { name } }'),
    );
    expect(operation?.requestId).toEqual(expect.any(String));

    const requestId = operation?.requestId;
    const queries = await entries('query');
    const logs = await entries<{ message?: string }>('log');

    expect(queries.some((query) => query.requestId === requestId)).toBe(true);
    expect(
      logs.some(
        (log) =>
          log.requestId === requestId &&
          log.payload.message?.startsWith('Fetching orders'),
      ),
    ).toBe(true);
  });

  it('names the statement GET /orders/lines ran per line, and tags each run N+1', async () => {
    const requests = await http()
      .get(`${API}/requests`)
      .query({ nPlusOne: 'true', limit: 100 })
      .expect(200);
    const lines = (
      requests.body as {
        data: (Entry<{
          path: string;
          nPlusOne?: { query: string; count: number }[];
        }> & { requestId: string })[];
      }
    ).data.find(({ payload }) => payload.path === '/orders/lines');

    const findings = lines?.payload.nPlusOne ?? [];
    expect(findings).toHaveLength(1);
    expect(findings[0]?.query).toMatch(/from "products".* where .*= \?/);
    expect(orderLines).toBeGreaterThanOrEqual(5);
    expect(findings[0]?.count).toBe(orderLines);

    const runs = await http()
      .get(`${API}/queries`)
      .query({ nPlusOne: 'true', requestId: lines?.requestId, limit: 100 })
      .expect(200);
    expect((runs.body as { data: Entry[] }).data).toHaveLength(orderLines);
  });

  it('tags the product lookups of orders { items { product } } N+1 as well', async () => {
    const requests = await http()
      .get(`${API}/requests`)
      .query({ nPlusOne: 'true', limit: 100 })
      .expect(200);
    const linesRequest = (
      requests.body as {
        data: (Entry<{ path: string }> & { requestId: string })[];
      }
    ).data.find(({ payload }) => payload.path === '/orders/lines')?.requestId;
    expect(linesRequest).toBeDefined();
    const runs = await http()
      .get(`${API}/queries`)
      .query({ nPlusOne: 'true', limit: 1000 })
      .expect(200);
    const elsewhere = new Map<string, number>();
    for (const { requestId, payload } of (
      runs.body as {
        data: (Entry<{ query: string }> & { requestId: string })[];
      }
    ).data) {
      if (requestId === linesRequest || !payload.query.includes('"products"'))
        continue;
      elsewhere.set(requestId, (elsewhere.get(requestId) ?? 0) + 1);
    }

    // One product per order line, from the operation's own request.
    expect([...elsewhere.values()]).toContain(orderLines);
  });

  it('records a partly and a wholly failed import as such', async () => {
    const statuses = (await entries<{ status: string }>('batch')).map(
      ({ payload }) => payload.status,
    );

    expect(statuses).toEqual(expect.arrayContaining(['partial', 'failed']));
  });

  it('plans a recorded SELECT on request, and refuses an INSERT', async () => {
    const queries = await http()
      .get(`${API}/queries`)
      .query({ limit: 500 })
      .expect(200);
    const recorded = (
      queries.body as { data: (Entry<{ query: string }> & { id: number })[] }
    ).data;
    const select = recorded.find(({ payload }) =>
      /^SELECT .* FROM "products" .* WHERE /.test(payload.query),
    );
    const insert = recorded.find(({ payload }) =>
      payload.query.startsWith('INSERT'),
    );

    const planned = await http()
      .get(`${API}/queries/${select?.id}/explain`)
      .expect(200);
    const plan = (planned.body as { data: { database: string; plan: string } })
      .data;
    expect(plan.database).toBe('sqlite');
    expect(plan.plan).toMatch(/^QUERY PLAN\n`--SEARCH/);

    const refused = await http()
      .get(`${API}/queries/${insert?.id}/explain`)
      .expect(400);
    expect(
      (refused.body as { error: { details: { reason: string } } }).error.details
        .reason,
    ).toBe('not-select');
  });

  it('records the taken-email INSERT once, as failed, with the driver error', async () => {
    const inserts = (
      await entries<{ query: string; parameters?: unknown[]; error?: string }>(
        'query',
      )
    ).filter(
      ({ payload }) =>
        payload.query.startsWith('INSERT INTO "users"') &&
        payload.parameters?.includes('alice@example.com'),
    );

    expect(inserts.map(({ payload }) => payload.error)).toEqual([
      expect.stringContaining('UNIQUE constraint failed: users.email'),
    ]);
  });

  it('names each @OnEvent listener by class and method', async () => {
    const created = await entries<{ name: string; listeners: string[] }>(
      'event',
    );

    expect(
      created.find(({ payload }) => payload.name === 'user.created')?.payload
        .listeners,
    ).toEqual(['UserEventsListener.sendWelcomeMail']);
  });

  it("records the transporter's default sender on every mail", async () => {
    const mail = await eventually<{ from?: string }>('mail');

    expect(mail.length).toBeGreaterThan(0);
    for (const { payload } of mail) {
      expect(payload.from).toBe('"NestLens Example" <shop@example.com>');
    }
  });

  it('records a webhook as sent to the origin of its URL', async () => {
    const webhooks = await eventually<{ type: string; recipient: string }>(
      'notification',
      (e) => e.payload.type === 'webhook',
    );

    expect(
      webhooks
        .filter(({ payload }) => payload.type === 'webhook')
        .map(({ payload }) => payload.recipient),
    ).toContain(new URL(selfUrl).origin + '/***');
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

    it('records the invoice jobs, a retry and a failure for good', async () => {
      const expected = [
        'send-invoice completed',
        'sync-to-erp delayed',
        'sync-to-erp completed',
        'sync-to-erp failed',
        'payment-reminder delayed',
      ];
      const label = ({ payload }: Entry<{ name: string; status: string }>) =>
        `${payload.name} ${payload.status}`;

      // Each outcome on its own: the retried sync completes after its backoff,
      // which can come after the guest order's sync has already failed for
      // good, so waiting for one of them said nothing about the other.
      let jobs: Entry<{ name: string; status: string }>[] = [];
      for (const outcome of expected) {
        jobs = await eventually<{ name: string; status: string }>(
          'job',
          (e) => label(e) === outcome,
        );
      }

      expect(jobs.map(label)).toEqual(expect.arrayContaining(expected));
    });
  });
});
