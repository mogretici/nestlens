/**
 * Replaying a recorded request, over real HTTP, on both platforms.
 *
 * A replay runs the application's code again, with whatever side effects that
 * has, so everything here is about what it refuses: off unless switched on,
 * off in production unless named, a path that can only ever be one of this
 * application's own, headers that cannot steer the connection, masked values
 * that are never sent as if they were the real ones, and a caller that has to
 * be the dashboard itself rather than a page somewhere else.
 */
import { describe, it, expect, beforeAll, afterAll, afterEach, vi } from 'vitest';
import {
  Body,
  Controller,
  Get,
  Header,
  Headers,
  INestApplication,
  Module,
  Post,
  Redirect,
  Req,
} from '@nestjs/common';
import { NestFactory } from '@nestjs/core';
import { ExpressAdapter } from '@nestjs/platform-express';
import { FastifyAdapter } from '@nestjs/platform-fastify';
import { Socket } from 'net';
import { createServer, get as httpGet, type Server } from 'http';
import type { AddressInfo } from 'net';
import request from 'supertest';
import { NestLensModule } from '../../nestlens.module';
import { NestLensConfig } from '../../nestlens.config';
import { CollectorService } from '../../core/collector.service';
import { STORAGE, StorageInterface } from '../../core/storage';
import { NestLensDashboardServer } from '../../api/dashboard-server';
import { Entry, HttpClientEntry, RequestEntry } from '../../types';

const API = '/nestlens/__nestlens__/api';

/** What `GET /orders/outgoing` calls, when a test has started it. */
let upstreamUrl = 'http://127.0.0.1:9';

/** Held open by `GET /orders/slow` until a test lets it go. */
let releaseSlow: () => void = () => undefined;
let slowGate: Promise<void> = Promise.resolve();
/** How many `GET /orders/slow` handlers are waiting on the gate now. */
let slowWaiting = 0;
const holdSlow = (): void => {
  slowGate = new Promise((resolve) => {
    releaseSlow = resolve;
  });
};

@Controller('orders')
class OrdersController {
  @Post()
  create(
    @Body() body: unknown,
    @Headers() headers: Record<string, string>,
    @Req() req: { url: string; method: string },
  ): { echoed: unknown; headers: Record<string, string>; url: string; method: string } {
    return { echoed: body, headers, url: req.url, method: req.method };
  }

  @Get('echo')
  echo(
    @Headers() headers: Record<string, string>,
    @Req() req: { url: string },
  ): { headers: Record<string, string>; url: string } {
    return { headers, url: req.url };
  }

  @Get('big')
  big(): { data: string } {
    return { data: 'x'.repeat(100_000) };
  }

  @Get('cookie')
  @Header('Set-Cookie', 'sid=very-secret-session')
  cookie(): { accessToken: string; ok: boolean } {
    return { accessToken: 'tok-123', ok: true };
  }

  @Get('away')
  @Redirect('http://evil.example/steal', 302)
  away(): void {
    return undefined;
  }

  @Get('outgoing')
  async outgoing(): Promise<{ upstream: number }> {
    const status = await new Promise<number>((resolve, reject) => {
      httpGet(`${upstreamUrl}/ping`, (response) => {
        response.resume();
        response.on('end', () => resolve(response.statusCode ?? 0));
      }).on('error', reject);
    });
    return { upstream: status };
  }

  @Get('slow')
  async slow(): Promise<{ slow: boolean }> {
    slowWaiting += 1;
    try {
      await slowGate;
    } finally {
      slowWaiting -= 1;
    }
    return { slow: true };
  }
}

type AdapterName = 'Express' | 'Fastify';

const build = async (
  config: NestLensConfig,
  adapter: AdapterName = 'Express',
): Promise<INestApplication> => {
  @Module({ imports: [NestLensModule.forRoot(config)], controllers: [OrdersController] })
  class AppModule {}

  const app = await NestFactory.create(
    AppModule,
    adapter === 'Fastify' ? new FastifyAdapter() : new ExpressAdapter(),
    { logger: false },
  );
  await app.listen(0, '127.0.0.1');
  if (adapter === 'Fastify') {
    await (app.getHttpAdapter().getInstance() as unknown as { ready(): Promise<void> }).ready();
  }
  return app;
};

const ENABLED: NestLensConfig = { replay: { enabled: true } };

const requests = async (app: INestApplication): Promise<RequestEntry[]> => {
  await app.get(CollectorService).flush();
  const entries = await app.get<StorageInterface>(STORAGE).find({ type: 'request', limit: 100 });
  return entries.filter((entry): entry is RequestEntry => entry.type === 'request');
};

/** Records one request and answers with its entry. */
const recordOriginal = async (
  app: INestApplication,
  send: (agent: ReturnType<typeof request>) => request.Test = (agent) =>
    agent
      .post('/orders')
      .set('Authorization', 'Bearer real-secret')
      .send({ item: 'book', password: 'hunter2' }),
): Promise<RequestEntry> => {
  const before = new Set((await requests(app)).map((entry) => entry.id));
  await send(request(app.getHttpServer()));
  const added = (await requests(app)).filter((entry) => !before.has(entry.id));
  expect(added).toHaveLength(1);
  return added[0];
};

const replay = (
  app: INestApplication,
  body: Record<string, unknown>,
  headers: Record<string, string> = { 'Sec-Fetch-Site': 'same-origin' },
): request.Test => {
  const call = request(app.getHttpServer()).post(`${API}/replay`);
  for (const [name, value] of Object.entries(headers)) call.set(name, value);
  return call.send(body);
};

describe.each<AdapterName>(['Express', 'Fastify'])('request replay on %s', (adapter) => {
  let app: INestApplication;
  let original: RequestEntry;

  beforeAll(async () => {
    app = await build(ENABLED, adapter);
    original = await recordOriginal(app);
  });

  afterAll(async () => {
    await app?.close();
  });

  afterEach(() => {
    vi.restoreAllMocks();
  });

  it('runs the edited request through the application and answers with its response', async () => {
    const response = await replay(app, {
      entryId: original.id,
      method: 'POST',
      path: '/orders?source=replay',
      headers: ['Content-Type: application/json', 'X-Trace: abc'],
      body: JSON.stringify({ item: 'pen' }),
    });

    expect(response.status).toBe(200);
    expect(response.body.success).toBe(true);
    const result = response.body.data;
    expect(result.replayOf).toBe(original.id);
    expect(result.response.status).toBe(201);
    const echoed = JSON.parse(result.response.body);
    expect(echoed.echoed).toEqual({ item: 'pen' });
    expect(echoed.url).toBe('/orders?source=replay');
    expect(echoed.method).toBe('POST');
    expect(echoed.headers['x-trace']).toBe('abc');
  });

  it('records the replay as a request tagged REPLAY, linked to the original', async () => {
    const response = await replay(app, {
      entryId: original.id,
      method: 'GET',
      path: '/orders/echo?marker=link-test',
    });
    expect(response.status).toBe(200);

    const replayed = (await requests(app)).find(
      (entry) => entry.payload.url === '/orders/echo?marker=link-test',
    );
    expect(replayed).toBeDefined();
    expect(replayed!.payload.replayOf).toBe(original.id);
    expect(replayed!.tags).toContain('REPLAY');
    expect(response.body.data.requestId).toBe(replayed!.requestId);
  });

  it('does not mark an ordinary request as a replay', async () => {
    await request(app.getHttpServer()).get('/orders/echo?marker=ordinary');

    const ordinary = (await requests(app)).find(
      (entry) => entry.payload.url === '/orders/echo?marker=ordinary',
    );
    expect(ordinary!.payload.replayOf).toBeUndefined();
    expect(ordinary!.tags ?? []).not.toContain('REPLAY');
  });

  it('strips headers that would steer the connection or the client address, and says so', async () => {
    const response = await replay(app, {
      entryId: original.id,
      method: 'GET',
      path: '/orders/echo',
      headers: [
        'Host: evil.example',
        'Connection: keep-alive, X-Trace',
        'Keep-Alive: timeout=5',
        'Transfer-Encoding: chunked',
        'Content-Length: 999',
        'Upgrade: websocket',
        'Proxy-Authorization: Basic Zm9vOmJhcg==',
        'Proxy-Connection: keep-alive',
        'TE: trailers',
        'Trailer: X-Checksum',
        'Expect: 100-continue',
        'X-Forwarded-For: 203.0.113.9',
        'X-Forwarded-Host: evil.example',
        'Forwarded: for=203.0.113.9',
        'X-Real-IP: 203.0.113.9',
        'Accept-Encoding: gzip',
        'X-Trace: named-by-connection',
        'X-Kept: yes',
      ],
    });

    expect(response.status).toBe(200);
    const seen = JSON.parse(response.body.data.response.body).headers as Record<string, string>;
    expect(seen['x-kept']).toBe('yes');
    for (const name of [
      'keep-alive',
      'transfer-encoding',
      'upgrade',
      'proxy-authorization',
      'proxy-connection',
      'te',
      'trailer',
      'expect',
      'x-forwarded-for',
      'x-forwarded-host',
      'forwarded',
      'x-real-ip',
      'accept-encoding',
      'x-trace',
    ]) {
      expect(seen[name], name).toBeUndefined();
    }
    expect(seen.host).not.toBe('evil.example');
    expect(seen['content-length']).toBeUndefined();

    const stripped = (response.body.data.request.stripped as Array<{ name: string }>).map(
      (header) => header.name,
    );
    expect(stripped).toEqual(
      expect.arrayContaining([
        'host',
        'connection',
        'transfer-encoding',
        'content-length',
        'x-trace',
      ]),
    );
  });

  it("never forwards the dashboard caller's own cookies or authorization", async () => {
    const response = await replay(
      app,
      { entryId: original.id, method: 'GET', path: '/orders/echo' },
      {
        'Sec-Fetch-Site': 'same-origin',
        Cookie: 'dashboard-session=mine',
        Authorization: 'Basic ZGFzaGJvYXJkOnVzZXI=',
      },
    );

    const seen = JSON.parse(response.body.data.response.body).headers as Record<string, string>;
    expect(seen.cookie).toBeUndefined();
    expect(seen.authorization).toBeUndefined();
  });

  it('does not follow a redirect, wherever it points', async () => {
    const response = await replay(app, {
      entryId: original.id,
      method: 'GET',
      path: '/orders/away',
    });

    expect(response.status).toBe(200);
    expect(response.body.data.response.status).toBe(302);
    expect(response.body.data.response.headers.location).toBe('http://evil.example/steal');
  });

  it('opens no network connection: the request is handed to the server in process', async () => {
    const connect = vi.spyOn(Socket.prototype, 'connect');

    const response = await replay(app, {
      entryId: original.id,
      method: 'GET',
      path: '/orders/echo',
    });

    expect(response.body.data.response.status).toBe(200);
    // One connection: supertest's, to the NestLens API. Any other would be the
    // replay reaching out over the network.
    const replayConnects = connect.mock.calls.filter((call) => {
      // `net.connect` hands the socket its normalised arguments as one array.
      const first: unknown = Array.isArray(call[0]) ? call[0][0] : call[0];
      const port =
        typeof first === 'object' && first !== null ? (first as { port?: unknown }).port : first;
      return String(port) !== String((app.getHttpServer().address() as AddressInfo).port);
    });
    expect(connect).toHaveBeenCalledTimes(1);
    expect(replayConnects).toEqual([]);
  });

  it('masks the response headers and body it shows', async () => {
    const response = await replay(app, {
      entryId: original.id,
      method: 'GET',
      path: '/orders/cookie',
    });

    const shown = response.body.data.response;
    expect(shown.status).toBe(200);
    expect(JSON.stringify(shown.headers)).not.toContain('very-secret-session');
    expect(shown.body).not.toContain('tok-123');
    expect(JSON.parse(shown.body).ok).toBe(true);
  });

  it('withholds a response body over the limit, and says how large it was', async () => {
    const response = await replay(app, {
      entryId: original.id,
      method: 'GET',
      path: '/orders/big',
    });

    const shown = response.body.data.response;
    expect(shown.status).toBe(200);
    expect(shown.truncated).toBe(true);
    expect(shown.body).toBeUndefined();
    expect(shown.size).toBeGreaterThan(64 * 1024);
  });
});

describe('request replay, switched off', () => {
  let app: INestApplication;

  beforeAll(async () => {
    app = await build({});
  });

  afterAll(async () => {
    await app?.close();
  });

  it('is off by default, and refuses with how to switch it on', async () => {
    const original = await recordOriginal(app);
    const response = await replay(app, {
      entryId: original.id,
      method: 'GET',
      path: '/orders/echo',
    });

    expect(response.status).toBe(403);
    expect(response.body.error.code).toBe('ERR_REPLAY_DISABLED');
    expect(response.body.error.message).toContain('replay: { enabled: true }');
  });

  it('reports itself off on the status endpoint', async () => {
    const response = await request(app.getHttpServer()).get(`${API}/replay/status`);

    expect(response.status).toBe(200);
    expect(response.body.data.enabled).toBe(false);
    expect(response.body.data.reason).toContain('replay: { enabled: true }');
  });
});

describe('request replay in production', () => {
  const previous = process.env.NODE_ENV;

  afterEach(() => {
    process.env.NODE_ENV = previous;
  });

  it('is refused in production even when switched on', async () => {
    const app = await build({
      authorization: { allowedEnvironments: null },
      replay: { enabled: true },
    });
    try {
      const original = await recordOriginal(app);
      process.env.NODE_ENV = 'production';

      const response = await replay(app, {
        entryId: original.id,
        method: 'GET',
        path: '/orders/echo',
      });
      const status = await request(app.getHttpServer()).get(`${API}/replay/status`);

      expect(response.status).toBe(403);
      expect(response.body.error.code).toBe('ERR_REPLAY_DISABLED');
      expect(response.body.error.message).toContain("'production'");
      expect(response.body.error.message).toContain('allowedEnvironments');
      expect(status.body.data.enabled).toBe(false);
    } finally {
      await app.close();
    }
  });

  it('runs in production when the environment is named', async () => {
    const app = await build({
      authorization: { allowedEnvironments: null },
      replay: { enabled: true, allowedEnvironments: ['production'] },
    });
    try {
      const original = await recordOriginal(app);
      process.env.NODE_ENV = 'production';

      const response = await replay(app, {
        entryId: original.id,
        method: 'GET',
        path: '/orders/echo',
      });

      expect(response.status).toBe(200);
      expect(response.body.data.response.status).toBe(200);
    } finally {
      await app.close();
    }
  });
});

describe('request replay refusals', () => {
  let app: INestApplication;
  let original: RequestEntry;

  beforeAll(async () => {
    app = await build({ ...ENABLED, replay: { enabled: true, timeoutMs: 200 } });
    original = await recordOriginal(app);
  });

  afterAll(async () => {
    releaseSlow();
    await app?.close();
  });

  const refused = async (
    body: Record<string, unknown>,
  ): Promise<{ status: number; code: string; message: string }> => {
    const response = await replay(app, { entryId: original.id, method: 'GET', ...body });
    return {
      status: response.status,
      code: response.body.error?.code,
      message: response.body.error?.message,
    };
  };

  it.each([
    ['an absolute URL', 'http://evil.example/x'],
    ['an absolute URL with another scheme', 'file:///etc/passwd'],
    ['a protocol-relative URL', '//evil.example/x'],
    ['a backslash that some parsers read as a slash', '/\\evil.example/x'],
    ['a path without its leading slash', 'orders'],
    ['a dot-dot segment', '/orders/../nestlens/__nestlens__/api/entries'],
    ['an encoded dot-dot segment', '/orders/%2e%2e/nestlens'],
    ['a mixed-case encoded dot-dot segment', '/orders/%2E%2e/x'],
    ['a dot segment', '/orders/./echo'],
    ['an encoded slash', '/orders%2fecho'],
    ['an encoded backslash', '/orders%5cecho'],
    ['an encoded NUL', '/orders%00'],
    ['malformed percent-encoding', '/orders/%zz'],
    ['a space', '/orders/ echo'],
    ['a line break', '/orders\r\nX-Injected: 1'],
    ['a fragment', '/orders/echo#top'],
    ['a non-ASCII character', '/orders/é'],
    ['NestLens own API', '/nestlens/__nestlens__/api/entries'],
    ['NestLens own dashboard', '/nestlens'],
    ['NestLens own API, percent-encoded', '/nest%6cens/__nestlens__/api/entries'],
  ])('refuses %s as the path', async (_name, path) => {
    const answer = await refused({ path });

    expect(answer.status).toBe(400);
    expect(answer.code).toMatch(/^ERR_(VALIDATION|BAD_REQUEST)$/);
  });

  it.each(['TRACE', 'CONNECT', 'get ', 'PROPFIND'])('refuses the method %s', async (method) => {
    const answer = await refused({ method, path: '/orders/echo' });

    expect(answer.status).toBe(400);
  });

  it.each([
    ['a header with a line break in its value', ['X-A: one\r\nX-Injected: two']],
    ['a header with a NUL in its value', ['X-A: one\u0000two']],
    ['a header whose name is not a token', ['X A: one']],
    ['a pseudo-header', [':authority: evil.example']],
    ['a line without a colon', ['no-colon-here']],
    ['a header value over 8 KiB', [`X-Big: ${'a'.repeat(8 * 1024 + 1)}`]],
    ['more than 100 headers', Array.from({ length: 101 }, (_, i) => `X-H${i}: v`)],
  ])('refuses %s', async (_name, headers) => {
    const answer = await refused({ path: '/orders/echo', headers });

    expect(answer.status).toBe(400);
  });

  it('refuses a body over 64 KiB', async () => {
    const answer = await refused({
      method: 'POST',
      path: '/orders',
      body: 'a'.repeat(64 * 1024 + 1),
    });

    expect(answer.status).toBe(400);
  });

  describe('masked values', () => {
    it('refuses the masked authorization the entry was recorded with', async () => {
      const recordedAuthorization = Object.entries(original.payload.headers ?? {}).find(
        ([name]) => name.toLowerCase() === 'authorization',
      );
      expect(recordedAuthorization?.[1]).toBe('***REDACTED***');

      const answer = await refused({
        path: '/orders/echo',
        headers: [`Authorization: ${recordedAuthorization![1]}`],
      });

      expect(answer.status).toBe(422);
      expect(answer.code).toBe('ERR_REPLAY_UNRESOLVED');
      expect(answer.message).toContain('authorization');
    });

    it("refuses a header holding the request watcher's own mask", async () => {
      const answer = await refused({ path: '/orders/echo', headers: ['Cookie: ***'] });

      expect(answer.status).toBe(422);
      expect(answer.message).toContain('cookie');
    });

    it('refuses a body with a masked value in it', async () => {
      const answer = await refused({
        method: 'POST',
        path: '/orders',
        headers: ['Content-Type: application/json'],
        body: JSON.stringify(original.payload.body),
      });

      expect(JSON.stringify(original.payload.body)).toContain('***REDACTED***');
      expect(answer.status).toBe(422);
      expect(answer.message).toContain('body');
    });

    it('refuses a path with a masked query value in it', async () => {
      const answer = await refused({ path: '/orders/echo?token=***REDACTED***' });

      expect(answer.status).toBe(422);
      expect(answer.message).toContain('path');
    });

    it('refuses a body NestLens kept only the size of', async () => {
      const answer = await refused({
        method: 'POST',
        path: '/orders',
        headers: ['Content-Type: application/json'],
        body: JSON.stringify({ _truncated: true, _size: 120_000 }),
      });

      expect(answer.status).toBe(422);
      expect(answer.message).toContain('too large');
    });

    it('sends the request once each placeholder is filled in', async () => {
      const response = await replay(app, {
        entryId: original.id,
        method: 'POST',
        path: '/orders',
        headers: ['Content-Type: application/json', 'Authorization: Bearer typed-by-hand'],
        body: JSON.stringify({ item: 'book', password: 'typed-by-hand' }),
      });

      expect(response.status).toBe(200);
      expect(response.body.data.response.status).toBe(201);
    });
  });

  describe('the entry it starts from', () => {
    it('answers 404 for an entry that is not stored', async () => {
      const answer = await refused({ entryId: 999_999, path: '/orders/echo' });

      expect(answer.status).toBe(404);
    });

    it('refuses an entry that is not an HTTP request', async () => {
      const collector = app.get(CollectorService);
      await collector.collect('log', { level: 'log', message: 'not a request' });
      await collector.flush();
      const [log] = (await app
        .get<StorageInterface>(STORAGE)
        .find({ type: 'log', limit: 1 })) as Entry[];

      const answer = await refused({ entryId: log.id, path: '/orders/echo' });

      expect(answer.status).toBe(400);
      expect(answer.message).toContain('HTTP request');
    });
  });

  describe('who may ask', () => {
    it('refuses a body that is not JSON, which a cross-site form could send', async () => {
      const response = await request(app.getHttpServer())
        .post(`${API}/replay`)
        .set('Content-Type', 'application/x-www-form-urlencoded')
        .send(`entryId=${original.id}&method=GET&path=/orders/echo`);

      expect(response.status).toBe(415);
    });

    it('refuses text/plain, the other content type a page may send without asking', async () => {
      const response = await request(app.getHttpServer())
        .post(`${API}/replay`)
        .set('Content-Type', 'text/plain')
        .send(JSON.stringify({ entryId: original.id, method: 'GET', path: '/orders/echo' }));

      expect(response.status).toBe(415);
    });

    it.each(['cross-site', 'same-site'])('refuses Sec-Fetch-Site: %s', async (site) => {
      const response = await replay(
        app,
        { entryId: original.id, method: 'GET', path: '/orders/echo' },
        { 'Sec-Fetch-Site': site },
      );

      expect(response.status).toBe(403);
    });

    it('refuses an Origin that is not the dashboard', async () => {
      const response = await replay(
        app,
        { entryId: original.id, method: 'GET', path: '/orders/echo' },
        { Origin: 'http://evil.example' },
      );

      expect(response.status).toBe(403);
    });

    it('refuses the opaque Origin a sandboxed page sends', async () => {
      const response = await replay(
        app,
        { entryId: original.id, method: 'GET', path: '/orders/echo' },
        { Origin: 'null' },
      );

      expect(response.status).toBe(403);
    });

    it('takes a caller that names no site at all, as a script or the MCP server does', async () => {
      const response = await replay(
        app,
        { entryId: original.id, method: 'GET', path: '/orders/echo' },
        {},
      );

      expect(response.status).toBe(200);
    });

    it('takes an Origin that is the dashboard itself', async () => {
      const { port } = app.getHttpServer().address() as AddressInfo;
      const response = await replay(
        app,
        { entryId: original.id, method: 'GET', path: '/orders/echo' },
        { Origin: `http://127.0.0.1:${port}` },
      );

      expect(response.status).toBe(200);
    });
  });

  describe('time and concurrency', () => {
    it('gives up on a request that does not answer in time', async () => {
      holdSlow();
      try {
        const answer = await refused({ path: '/orders/slow' });

        expect(answer.status).toBe(504);
        expect(answer.code).toBe('ERR_REPLAY_TIMEOUT');
      } finally {
        releaseSlow();
      }
    });
  });
});

describe('request replay concurrency', () => {
  let app: INestApplication;
  let original: RequestEntry;

  beforeAll(async () => {
    app = await build(ENABLED);
    original = await recordOriginal(app);
  });

  afterAll(async () => {
    releaseSlow();
    await app?.close();
  });

  it('runs at most four at once, and refuses a fifth with a 429', async () => {
    holdSlow();
    const body = { entryId: original.id, method: 'GET', path: '/orders/slow' };
    const held = Array.from({ length: 4 }, () => replay(app, body).then((response) => response));
    // The four inside the application, each holding a slot, before the fifth arrives.
    await vi.waitFor(() => expect(slowWaiting).toBe(4), { timeout: 10_000 });

    const fifth = await replay(app, body);
    releaseSlow();
    const answered = await Promise.all(held);

    expect(fifth.status).toBe(429);
    expect(answered.map((response) => response.status)).toEqual([200, 200, 200, 200]);
  });
});

describe('request replay behind the guard', () => {
  it('is refused by the authorization the rest of the API has', async () => {
    const app = await build({
      replay: { enabled: true },
      authorization: { canAccess: () => false },
    });
    try {
      const response = await replay(app, { entryId: 1, method: 'GET', path: '/orders/echo' });

      expect(response.status).toBe(403);
      expect(response.body.error.code).toBe('ERR_FORBIDDEN');
    } finally {
      await app.close();
    }
  });
});

describe('request replay from a dashboard on its own listener', () => {
  it('replays into the application, not into the dashboard listener', async () => {
    const app = await build({
      replay: { enabled: true },
      server: { host: '127.0.0.1', port: 0 },
    });
    try {
      const original = await recordOriginal(app, (agent) => agent.get('/orders/echo?first=1'));
      const address = app.get(NestLensDashboardServer).address()!;

      const response = await request(`http://127.0.0.1:${address.port}`)
        .post(`${API}/replay`)
        .send({ entryId: original.id, method: 'GET', path: '/orders/echo?again=1' });

      expect(response.status).toBe(200);
      expect(response.body.data.response.status).toBe(200);
      expect(JSON.parse(response.body.data.response.body).url).toBe('/orders/echo?again=1');
    } finally {
      await app.close();
    }
  });
});

describe('request replay and the HTTP client watcher', () => {
  let upstream: Server;
  let app: INestApplication;

  beforeAll(async () => {
    upstream = createServer((_req, res) => res.end('pong'));
    await new Promise<void>((resolve) => upstream.listen(0, '127.0.0.1', resolve));
    upstreamUrl = `http://127.0.0.1:${(upstream.address() as AddressInfo).port}`;
    app = await build({ replay: { enabled: true }, watchers: { httpClient: true } });
  });

  afterAll(async () => {
    await app?.close();
    await new Promise((resolve) => upstream.close(resolve));
  });

  it("records the application's own calls during a replay, and not the replay itself", async () => {
    const original = await recordOriginal(app, (agent) => agent.get('/orders/outgoing'));

    const response = await replay(app, {
      entryId: original.id,
      method: 'GET',
      path: '/orders/outgoing',
    });
    expect(response.body.data.response.status).toBe(200);

    await app.get(CollectorService).flush();
    const calls = (await app
      .get<StorageInterface>(STORAGE)
      .find({ type: 'http-client', limit: 100 })) as HttpClientEntry[];
    const urls = calls.map((call) => call.payload.url);

    expect(urls.filter((url) => url.startsWith(upstreamUrl))).toHaveLength(2);
    expect(urls.filter((url) => url.includes('replay.nestlens.invalid'))).toEqual([]);
    // The test client's own call that recorded the original is one; the
    // replay would be a second, to a host nothing resolves.
    const { port } = app.getHttpServer().address() as AddressInfo;
    expect(urls.filter((url) => url.includes('/orders/outgoing'))).toEqual([
      `http://127.0.0.1:${port}/orders/outgoing`,
    ]);
  });
});

describe('replaying a request recorded without its headers', () => {
  let app: INestApplication;

  beforeAll(async () => {
    app = await build({ ...ENABLED, watchers: { request: { captureHeaders: false } } });
  });

  afterAll(async () => {
    await app?.close();
  });

  it('sends it to the Host it was sent to, which is recorded whatever captureHeaders says', async () => {
    const original = await recordOriginal(app, (agent) =>
      agent.get('/orders/echo').set('Host', 'shop.example:8080'),
    );
    expect(original.payload.headers).toBeUndefined();
    expect(original.payload.hostname).toBe('shop.example:8080');

    const response = await replay(app, {
      entryId: original.id,
      method: 'GET',
      path: '/orders/echo',
    });

    expect(response.status).toBe(200);
    expect(JSON.parse(response.body.data.response.body).headers.host).toBe('shop.example:8080');
  });
});

describe('replaying a request whose recorded hostname was masked', () => {
  let app: INestApplication;

  beforeAll(async () => {
    // A term that names `hostname` and not `host`: the copy is masked, the
    // header is not.
    app = await build({ ...ENABLED, security: { dataMasking: { sensitiveParams: ['hostname'] } } });
  });

  afterAll(async () => {
    await app?.close();
  });

  it('sends it to the Host header it was recorded with, not to localhost', async () => {
    const original = await recordOriginal(app, (agent) =>
      agent.get('/orders/echo').set('Host', 'shop.example:8080'),
    );
    expect(original.payload.hostname).toBe('***REDACTED***');
    expect(original.payload.headers?.host).toBe('shop.example:8080');

    const response = await replay(app, {
      entryId: original.id,
      method: 'GET',
      path: '/orders/echo',
    });

    expect(response.status).toBe(200);
    expect(JSON.parse(response.body.data.response.body).headers.host).toBe('shop.example:8080');
  });
});
