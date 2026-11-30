/**
 * Outgoing calls recorded through Node's diagnostics channels.
 *
 * The axios interceptors only ever saw an instance handed over under
 * `NESTLENS_HTTP_CLIENT`, and the clients a production application calls most
 * do not go through one: openai-node uses the global `fetch` (undici),
 * firebase-admin uses `node:http`, google-auth-library reaches `node:http`
 * through gaxios and node-fetch. Their calls were invisible. Everything here is
 * a real call to a real server on the loopback interface — through the global
 * `fetch`, `http.request`, `https.request` and axios — never a stand-in for
 * the channel messages, whose shape is the thing that can change.
 */
import { describe, it, expect, beforeAll, afterAll, afterEach, vi } from 'vitest';
import { createServer, request as httpRequest, type Server, type IncomingMessage } from 'node:http';
import { request as httpsRequest } from 'node:https';
import type { AddressInfo } from 'node:net';
import { gzipSync } from 'node:zlib';
import axios from 'axios';
import { CollectorService } from '../../core/collector.service';
import { DataMaskerService } from '../../core/data-masker.service';
import { ENTRY_PAYLOAD_SHAPES } from '../../core/entry-payload-shapes';
import { runInRequestContext } from '../../core/request-context';
import { withoutRecording } from '../../core/unrecorded-calls';
import { HttpClientWatcherConfig, NestLensConfig } from '../../nestlens.config';
import { HttpClientWatcher } from '../../watchers/http-client.watcher';
import { HttpClientEntry } from '../../types';

type Payload = HttpClientEntry['payload'];

/**
 * Bodies travel on `undici:request:bodyChunkSent` and `bodyChunkReceived`,
 * which undici 7 added: Node 24 and later. Node 22's undici 6 publishes neither.
 */
const FETCH_BODIES = Number(process.versions.undici?.split('.')[0] ?? 0) >= 7;

const readBody = (req: IncomingMessage): Promise<string> =>
  new Promise((resolve) => {
    let body = '';
    req.setEncoding('utf8');
    req.on('data', (chunk: string) => (body += chunk));
    req.on('end', () => resolve(body));
  });

const BIG = 'x'.repeat(200 * 1024);

let server: Server;
let base: string;
let closedPort: number;

beforeAll(async () => {
  server = createServer(async (req, res) => {
    const body = await readBody(req);
    const url = req.url ?? '/';

    if (url.startsWith('/missing')) {
      res.statusCode = 404;
      res.setHeader('content-type', 'application/json');
      res.end(JSON.stringify({ message: 'no such thing' }));
      return;
    }
    if (url.startsWith('/gzip')) {
      res.setHeader('content-type', 'application/json');
      res.setHeader('content-encoding', 'gzip');
      res.end(gzipSync(JSON.stringify({ compressed: true, access_token: 'gz-secret' })));
      return;
    }
    if (url.startsWith('/big')) {
      res.setHeader('content-type', 'text/plain');
      res.end(BIG);
      return;
    }
    if (url.startsWith('/redirect')) {
      res.statusCode = 302;
      res.setHeader('location', `/json?after=${url.split('?')[1] ?? ''}`);
      res.end();
      return;
    }
    if (url.startsWith('/slow')) {
      await new Promise((resolve) => setTimeout(resolve, 200));
    }
    if (url.startsWith('/binary')) {
      res.setHeader('content-type', 'application/octet-stream');
      res.end(Buffer.from([0, 1, 2, 3, 255]));
      return;
    }

    res.setHeader('content-type', 'application/json');
    res.setHeader('set-cookie', 'session=server-secret');
    res.end(JSON.stringify({ received: body.length, token: 'response-secret', ok: true }));
  });
  await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve));
  base = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;

  // A port that was listening a moment ago and is not now: refused, not filtered.
  const spare = createServer();
  await new Promise<void>((resolve) => spare.listen(0, '127.0.0.1', resolve));
  closedPort = (spare.address() as AddressInfo).port;
  await new Promise<void>((resolve) => spare.close(() => resolve()));
});

afterAll(async () => {
  await new Promise<void>((resolve) => server.close(() => resolve()));
});

describe('HttpClientWatcher through diagnostics channels', () => {
  const started: HttpClientWatcher[] = [];

  const watch = (
    options: HttpClientWatcherConfig = {},
    client?: unknown,
    collect: CollectorService['collect'] = vi.fn(async () => undefined),
  ): { watcher: HttpClientWatcher; collect: ReturnType<typeof vi.fn> } => {
    const collector = { collect } as unknown as CollectorService;
    const config: NestLensConfig = { watchers: { httpClient: { enabled: true, ...options } } };
    const watcher = new HttpClientWatcher(collector, config, client);
    watcher.onModuleInit();
    started.push(watcher);
    return { watcher, collect: collect as unknown as ReturnType<typeof vi.fn> };
  };

  afterEach(() => {
    for (const watcher of started.splice(0)) watcher.onModuleDestroy();
  });

  const payloads = (collect: ReturnType<typeof vi.fn>): Payload[] =>
    collect.mock.calls.filter(([type]) => type === 'http-client').map(([, payload]) => payload);

  /** The one entry recorded for a URL, once it is there. */
  const recordedFor = async (collect: ReturnType<typeof vi.fn>, path: string): Promise<Payload> => {
    await vi.waitFor(() => {
      expect(payloads(collect).some((p) => p.path === path)).toBe(true);
    });
    const matching = payloads(collect).filter((p) => p.path === path);
    expect(matching).toHaveLength(1);
    return matching[0];
  };

  /** What storage receives: the watcher's payload, masked by the collector. */
  const stored = (payload: Payload): Payload =>
    new DataMaskerService().maskPayload(payload, ENTRY_PAYLOAD_SHAPES['http-client']) as Payload;

  /** Lets anything that would be recorded late be recorded. */
  const settle = (): Promise<void> => new Promise((resolve) => setTimeout(resolve, 50));

  describe('the global fetch (undici)', () => {
    it('records method, URL, status, duration and headers, with no client handed over', async () => {
      const { collect } = watch();

      const response = await fetch(`${base}/json?page=2`, {
        headers: { authorization: 'Bearer request-secret', 'x-trace': 'abc' },
      });
      await response.text();

      const payload = await recordedFor(collect, '/json?page=2');
      expect(payload).toMatchObject({
        method: 'GET',
        url: `${base}/json?page=2`,
        hostname: '127.0.0.1',
        statusCode: 200,
      });
      expect(payload.duration).toBeGreaterThanOrEqual(0);
      // Header terms are the collector's, applied to every entry's headers.
      expect(stored(payload).requestHeaders).toMatchObject({
        authorization: '***REDACTED***',
        'x-trace': 'abc',
      });
      expect(stored(payload).responseHeaders).toMatchObject({
        'content-type': 'application/json',
        'set-cookie': '***REDACTED***',
      });
      expect(payload.error).toBeUndefined();
    });

    it('records the bodies, masked, where undici publishes them', async () => {
      const { collect } = watch();

      const response = await fetch(`${base}/echo`, {
        method: 'POST',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify({ user: 'ada', password: 'request-secret' }),
      });
      await response.text();

      const payload = await recordedFor(collect, '/echo');
      expect(payload.method).toBe('POST');
      if (!FETCH_BODIES) {
        expect(payload.requestBody).toBeUndefined();
        expect(payload.responseBody).toBeUndefined();
        return;
      }
      expect(payload.requestBody).toEqual({ user: 'ada', password: '***REDACTED***' });
      expect(payload.responseBody).toMatchObject({ token: '***REDACTED***', ok: true });
      expect(JSON.stringify(payload)).not.toContain('request-secret');
      expect(JSON.stringify(payload)).not.toContain('response-secret');
    });

    it('decodes a compressed response before masking it', async () => {
      const { collect } = watch();

      await (await fetch(`${base}/gzip`)).json();

      const payload = await recordedFor(collect, '/gzip');
      if (!FETCH_BODIES) return;
      expect(payload.responseBody).toEqual({ compressed: true, access_token: '***REDACTED***' });
    });

    it('records the size of a body over maxBodySize, never the body', async () => {
      const { collect } = watch({ maxBodySize: 1024 });

      expect((await (await fetch(`${base}/big`)).text()).length).toBe(BIG.length);

      const payload = await recordedFor(collect, '/big');
      if (!FETCH_BODIES) return;
      expect(payload.responseBody).toEqual({ _truncated: true, _size: BIG.length });
    });

    it('records a binary body as its size', async () => {
      const { collect } = watch();

      await (await fetch(`${base}/binary`)).arrayBuffer();

      const payload = await recordedFor(collect, '/binary');
      if (!FETCH_BODIES) return;
      expect(payload.responseBody).toEqual({ _truncated: true, _size: 5, _reason: 'binary' });
    });

    it('captures no body when the options say not to', async () => {
      const { collect } = watch({ captureRequestBody: false, captureResponseBody: false });

      await (await fetch(`${base}/echo`, { method: 'POST', body: '{"a":1}' })).text();

      const payload = await recordedFor(collect, '/echo');
      expect(payload.requestBody).toBeUndefined();
      expect(payload.responseBody).toBeUndefined();
    });

    it('names the options that kept the bodies out', async () => {
      const { collect } = watch({ captureRequestBody: false, captureResponseBody: false });

      await (await fetch(`${base}/echo`, { method: 'POST', body: '{"a":1}' })).text();

      const payload = await recordedFor(collect, '/echo');
      expect(payload.notCaptured).toEqual([
        { field: 'requestBody', option: 'watchers.httpClient.captureRequestBody' },
        { field: 'responseBody', option: 'watchers.httpClient.captureResponseBody' },
      ]);
    });

    it('does not name the response body of a call no answer came back to', async () => {
      const { collect } = watch({ captureResponseBody: false });

      await expect(fetch(`http://127.0.0.1:${closedPort}/refused`)).rejects.toThrow();

      expect(await recordedFor(collect, '/refused')).not.toHaveProperty('notCaptured');
    });

    it('lists nothing as not captured when both bodies are kept', async () => {
      const { collect } = watch();

      await (await fetch(`${base}/echo`, { method: 'POST', body: '{"a":1}' })).text();

      expect(await recordedFor(collect, '/echo')).not.toHaveProperty('notCaptured');
    });

    it('records a refused connection with its error', async () => {
      const { collect } = watch();

      await expect(fetch(`http://127.0.0.1:${closedPort}/refused`)).rejects.toThrow();

      const payload = await recordedFor(collect, '/refused');
      expect(payload.statusCode).toBeUndefined();
      expect(payload.error).toContain('ECONNREFUSED');
    });

    it('records a 404 as the answer it is', async () => {
      const { collect } = watch();

      await (await fetch(`${base}/missing`)).text();

      expect((await recordedFor(collect, '/missing')).statusCode).toBe(404);
    });
  });

  describe('node:http and node:https', () => {
    const viaHttp = (path: string, body?: string): Promise<number | undefined> =>
      new Promise((resolve, reject) => {
        const req = httpRequest(
          `${base}${path}`,
          { method: body ? 'POST' : 'GET', headers: { 'x-api-key': 'request-secret' } },
          (res) => {
            res.resume();
            res.on('end', () => resolve(res.statusCode));
          },
        );
        req.on('error', reject);
        req.end(body);
      });

    it('records a request made with http.request', async () => {
      const { collect } = watch();

      expect(await viaHttp('/json?via=http', 'hello')).toBe(200);

      const payload = await recordedFor(collect, '/json?via=http');
      expect(payload).toMatchObject({
        method: 'POST',
        url: `${base}/json?via=http`,
        hostname: '127.0.0.1',
        statusCode: 200,
      });
      expect(stored(payload).requestHeaders).toMatchObject({ 'x-api-key': '***REDACTED***' });
      expect(stored(payload).responseHeaders).toMatchObject({ 'set-cookie': '***REDACTED***' });
      // node:http publishes no body on its channels.
      expect(payload.requestBody).toBeUndefined();
      expect(payload.responseBody).toBeUndefined();
    });

    it('records a refused connection with its error', async () => {
      const { collect } = watch();

      await expect(
        new Promise((resolve, reject) => {
          const req = httpRequest(`http://127.0.0.1:${closedPort}/refused-http`, resolve);
          req.on('error', reject);
          req.end();
        }),
      ).rejects.toThrow();

      const payload = await recordedFor(collect, '/refused-http');
      expect(payload.error).toContain('ECONNREFUSED');
      expect(payload.statusCode).toBeUndefined();
    });

    it('records an https request, which shares the channels', async () => {
      const { collect } = watch();

      // Plain HTTP on the other end, so the handshake fails: what is measured is
      // that an https.request is seen, whatever its outcome.
      const port = (server.address() as AddressInfo).port;
      await expect(
        new Promise((resolve, reject) => {
          const req = httpsRequest(`https://127.0.0.1:${port}/tls`, resolve);
          req.on('error', reject);
          req.end();
        }),
      ).rejects.toThrow();

      const payload = await recordedFor(collect, '/tls');
      expect(payload.url).toBe(`https://127.0.0.1:${port}/tls`);
      expect(payload.error).toBeDefined();
    });
  });

  describe('axios', () => {
    it('records a handed-over instance once, as its interceptors see it', async () => {
      const instance = axios.create();
      const { collect } = watch({}, instance);

      const response = await instance.post(`${base}/echo?via=axios`, {
        password: 'request-secret',
      });
      expect(response.status).toBe(200);
      await settle();

      const payload = await recordedFor(collect, '/echo?via=axios');
      // The interceptor's entry: axios hands it the bodies node:http does not.
      expect(payload.requestBody).toEqual({ password: '***REDACTED***' });
      expect(payload.responseBody).toMatchObject({ token: '***REDACTED***' });
    });

    it('leaves out an instance call by ignoreHosts and ignorePaths, under its baseURL', async () => {
      // An instance made with a baseURL is called with a path alone — often
      // without its leading slash. The checks read the URL axios sends to.
      const instance = axios.create({ baseURL: base });
      const { collect } = watch({ ignorePaths: ['/health'] }, instance);

      await instance.get('health');
      await instance.get('/health?deep=1');
      await instance.get('json?kept=axios');
      await settle();

      expect(payloads(collect).map((p) => p.path)).toEqual(['/json?kept=axios']);
      expect(payloads(collect)[0]).toMatchObject({ hostname: '127.0.0.1' });

      const hosted = axios.create({ baseURL: base });
      const { collect: hostCollect } = watch({ ignoreHosts: ['127.0.0.1'] }, hosted);
      await hosted.get('/json?ignored=axios');
      await settle();

      expect(payloads(hostCollect)).toEqual([]);
    });

    it('records a handed-over instance once when it fails', async () => {
      const instance = axios.create();
      const { collect } = watch({}, instance);

      await expect(instance.get(`${base}/missing?via=axios`)).rejects.toThrow();
      await expect(instance.get(`http://127.0.0.1:${closedPort}/refused-axios`)).rejects.toThrow();
      await settle();

      expect((await recordedFor(collect, '/missing?via=axios')).statusCode).toBe(404);
      expect((await recordedFor(collect, '/refused-axios')).error).toContain('ECONNREFUSED');
    });

    it('records a handed-over instance once through its fetch adapter', async () => {
      const instance = axios.create({ adapter: 'fetch' });
      const { collect } = watch({}, instance);

      await instance.get(`${base}/json?via=axios-fetch`);
      await settle();

      await recordedFor(collect, '/json?via=axios-fetch');
    });

    it('still records a plain call made to the same URL at the same time', async () => {
      const instance = axios.create();
      const { collect } = watch({}, instance);

      // The axios call is sent, and is still waiting for its answer, when the
      // plain one starts: the claim it made is taken, and does not take this one.
      const viaAxios = instance.get(`${base}/slow?same=1`);
      await new Promise((resolve) => setTimeout(resolve, 50));
      const plain = fetch(`${base}/slow?same=1`).then((r) => r.text());
      await Promise.all([viaAxios, plain]);

      await vi.waitFor(() => {
        expect(payloads(collect).filter((p) => p.path === '/slow?same=1')).toHaveLength(2);
      });
      await settle();
      expect(payloads(collect).filter((p) => p.path === '/slow?same=1')).toHaveLength(2);
    });

    it('records a handed-over instance once when it follows a redirect', async () => {
      const instance = axios.create();
      const { collect } = watch({}, instance);

      const response = await instance.post(`${base}/redirect?hop`, { a: 1 });
      expect(response.status).toBe(200);
      await (await fetch(`${base}/json?marker=redirect`)).text();
      await recordedFor(collect, '/json?marker=redirect');

      expect(payloads(collect).map((p) => p.path)).toEqual([
        '/redirect?hop',
        '/json?marker=redirect',
      ]);
    });

    it('records each hop of a redirect a plain fetch follows', async () => {
      const { collect } = watch();

      await (await fetch(`${base}/redirect?plain`)).text();

      expect((await recordedFor(collect, '/redirect?plain')).statusCode).toBe(302);
      expect((await recordedFor(collect, '/json?after=plain')).statusCode).toBe(200);
    });

    it('records an instance nobody handed over through the channel', async () => {
      const { collect } = watch();

      await axios.create().get(`${base}/json?via=bare-axios`);

      expect((await recordedFor(collect, '/json?via=bare-axios')).statusCode).toBe(200);
    });

    it('leaves later calls of the same caller to the channel', async () => {
      const instance = axios.create();
      const { collect } = watch({}, instance);

      await instance.get(`${base}/json?step=1`);
      await (await fetch(`${base}/json?step=2`)).text();

      await recordedFor(collect, '/json?step=1');
      await recordedFor(collect, '/json?step=2');
    });
  });

  describe('what is not recorded', () => {
    it("leaves out NestLens's own deliveries", async () => {
      const { collect } = watch();

      await withoutRecording(async () => (await fetch(`${base}/json?own=1`)).text());
      await (await fetch(`${base}/json?own=2`)).text();

      await recordedFor(collect, '/json?own=2');
      expect(payloads(collect).some((p) => p.path === '/json?own=1')).toBe(false);
    });

    it("leaves out calls to a NestLens API, the MCP server's included", async () => {
      const { collect } = watch();

      await (await fetch(`${base}/nestlens/__nestlens__/api/entries`)).text();
      await (await fetch(`${base}/json?after=api`)).text();

      await recordedFor(collect, '/json?after=api');
      expect(payloads(collect).some((p) => p.path?.includes('__nestlens__'))).toBe(false);
    });

    it('leaves out the hosts in ignoreHosts', async () => {
      const { collect } = watch({ ignoreHosts: ['127.0.0.1'] });

      await (await fetch(`${base}/json?ignored=1`)).text();
      await new Promise((resolve) => {
        const req = httpRequest(`${base}/json?ignored=2`, (res) => res.resume().on('end', resolve));
        req.end();
      });
      await settle();

      expect(payloads(collect)).toEqual([]);
    });

    it('leaves out the paths in ignorePaths, whatever the query string', async () => {
      // A search engine's health check polled every few seconds buried the
      // calls that mattered; the host carries those too, so ignoreHosts could
      // not be the answer.
      const { collect } = watch({ ignorePaths: ['/health'] });

      await (await fetch(`${base}/health?probe=1`)).text();
      await new Promise((resolve) => {
        const req = httpRequest(`${base}/health`, (res) => res.resume().on('end', resolve));
        req.end();
      });
      await (await fetch(`${base}/json?kept=1`)).text();
      await settle();

      expect(payloads(collect).map((p) => p.path)).toEqual(['/json?kept=1']);
    });

    it('records nothing through the channels when diagnosticsChannels is false', async () => {
      const { watcher, collect } = watch({ diagnosticsChannels: false });

      await (await fetch(`${base}/json?off=1`)).text();
      await settle();

      expect(payloads(collect)).toEqual([]);
      expect(watcher.watcherStatus().state).toBe('waiting');
    });

    it('records nothing once the module is destroyed', async () => {
      const { watcher, collect } = watch();
      watcher.onModuleDestroy();

      await (await fetch(`${base}/json?destroyed=1`)).text();
      await settle();

      expect(payloads(collect)).toEqual([]);
    });

    it('records nothing when switched off', async () => {
      const { collect } = watch({ enabled: false });

      await (await fetch(`${base}/json?disabled=1`)).text();
      await settle();

      expect(payloads(collect)).toEqual([]);
    });
  });

  describe('the request it belongs to', () => {
    it('carries the request id of the code that made the call', async () => {
      const { collect } = watch();

      await runInRequestContext('request-1', async () => {
        await (await fetch(`${base}/json?ctx=fetch`)).text();
        await new Promise((resolve) => {
          const req = httpRequest(`${base}/json?ctx=http`, (res) =>
            res.resume().on('end', resolve),
          );
          req.end();
        });
      });
      await (await fetch(`${base}/json?ctx=none`)).text();

      await recordedFor(collect, '/json?ctx=none');
      const requestIdOf = (path: string): unknown =>
        collect.mock.calls.find(([, payload]) => (payload as Payload).path === path)?.[2];
      expect(requestIdOf('/json?ctx=fetch')).toBe('request-1');
      expect(requestIdOf('/json?ctx=http')).toBe('request-1');
      expect(requestIdOf('/json?ctx=none')).toBeUndefined();
    });
  });

  describe('a fault of its own', () => {
    it('never reaches the call it is recording', async () => {
      const throwing = vi.fn(() => {
        throw new Error('collector exploded');
      });
      watch({}, undefined, throwing as unknown as CollectorService['collect']);
      const uncaught = vi.fn();
      process.on('uncaughtException', uncaught);

      try {
        const response = await fetch(`${base}/json?fault=1`);
        expect(await response.json()).toMatchObject({ ok: true });
        await settle();
      } finally {
        process.off('uncaughtException', uncaught);
      }

      expect(throwing).toHaveBeenCalled();
      expect(uncaught).not.toHaveBeenCalled();
    });
  });

  describe('its status', () => {
    it('is recording once the channels are subscribed, with no client handed over', () => {
      const { watcher } = watch();

      expect(watcher.watcherStatus()).toMatchObject({
        state: 'recording',
        reason: expect.stringContaining('diagnostics channels'),
      });
    });
  });
});
