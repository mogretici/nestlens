/**
 * The HTTP client tab of an application that handed nothing over.
 *
 * A real application under `NestLensModule.forRoot({ watchers: { httpClient:
 * true } })`, a route that calls out with the global `fetch` — as openai-node
 * does — and alerting posting to a webhook. What is measured is what reaches
 * storage: the application's call, belonging to the request that made it, and
 * neither NestLens's own delivery nor the calls this test makes to the
 * dashboard's API.
 */
import { describe, it, expect, beforeAll, afterAll, vi } from 'vitest';
import {
  Controller,
  Get,
  HttpException,
  HttpStatus,
  INestApplication,
  Module,
} from '@nestjs/common';
import { Test } from '@nestjs/testing';
import { createServer, type Server } from 'node:http';
import type { AddressInfo } from 'node:net';
import request from 'supertest';
import { STORAGE, StorageInterface } from '../../core/storage/storage.interface';
import { NestLensModule } from '../../nestlens.module';
import { Entry, HttpClientEntry } from '../../types';

let upstream: Server;
let upstreamUrl: string;
const deliveries: string[] = [];

@Controller('demo')
class DemoController {
  @Get('call-out')
  async callOut(): Promise<{ answer: unknown }> {
    const response = await fetch(`${upstreamUrl}/v1/models?api_key=sk-live-123`, {
      headers: { authorization: 'Bearer sk-live-123' },
    });
    return { answer: await response.json() };
  }

  @Get('explode')
  explode(): never {
    throw new HttpException('integration boom', HttpStatus.INTERNAL_SERVER_ERROR);
  }
}

describe('the HTTP client watcher with nothing handed over', () => {
  vi.setConfig({ testTimeout: 30_000, hookTimeout: 30_000 });

  let app: INestApplication;
  let storage: StorageInterface;
  let appUrl: string;

  beforeAll(async () => {
    upstream = createServer((req, res) => {
      if (req.url?.startsWith('/hook')) deliveries.push(req.url);
      req.resume();
      req.on('end', () => {
        res.setHeader('content-type', 'application/json');
        res.end(JSON.stringify({ data: [{ id: 'model-1' }] }));
      });
    });
    await new Promise<void>((resolve) => upstream.listen(0, '127.0.0.1', resolve));
    upstreamUrl = `http://127.0.0.1:${(upstream.address() as AddressInfo).port}`;

    @Module({
      imports: [
        NestLensModule.forRoot({
          watchers: { request: true, exception: true, httpClient: true },
          alerting: { enabled: true, webhooks: [{ url: `${upstreamUrl}/hook`, type: 'generic' }] },
        }),
      ],
      controllers: [DemoController],
    })
    class AppModule {}

    const moduleRef = await Test.createTestingModule({ imports: [AppModule] }).compile();
    app = moduleRef.createNestApplication({ logger: false });
    await app.listen(0, '127.0.0.1');
    appUrl = await app.getUrl();
    storage = app.get(STORAGE);
  });

  afterAll(async () => {
    await app.close();
    await new Promise<void>((resolve) => upstream.close(() => resolve()));
  });

  const stored = async (type: Entry['type']): Promise<Entry[]> =>
    (await storage.find({ type, limit: 1000 })) as Entry[];

  const modelCalls = async (): Promise<number> =>
    ((await stored('http-client')) as HttpClientEntry[]).filter((entry) =>
      entry.payload.path?.startsWith('/v1/models'),
    ).length;

  it('records a fetch call, masked, on the request that made it', async () => {
    await request(appUrl).get('/demo/call-out').expect(200);

    await vi.waitFor(async () => {
      const calls = (await stored('http-client')) as HttpClientEntry[];
      expect(calls.some((entry) => entry.payload.path?.startsWith('/v1/models'))).toBe(true);
    });

    const call = ((await stored('http-client')) as HttpClientEntry[]).find((entry) =>
      entry.payload.path?.startsWith('/v1/models'),
    );
    const served = (await stored('request')).find(
      (entry) => (entry.payload as { path?: string }).path === '/demo/call-out',
    );

    expect(call?.payload.statusCode).toBe(200);
    expect(call?.requestId).toBeDefined();
    expect(call?.requestId).toBe(served?.requestId);
    expect(JSON.stringify(call)).not.toContain('sk-live-123');
  });

  it("leaves NestLens's own webhook delivery and API calls out", async () => {
    await request(appUrl).get('/demo/explode').expect(500);
    await vi.waitFor(() => expect(deliveries.length).toBeGreaterThan(0));
    await request(appUrl).get('/nestlens/__nestlens__/api/entries').expect(200);

    // A call that is recorded, made after both: once it is in storage, so is
    // anything recorded before it — the collector flushes in order.
    const before = await modelCalls();
    await request(appUrl).get('/demo/call-out').expect(200);
    await vi.waitFor(async () => expect(await modelCalls()).toBe(before + 1));

    const paths = ((await stored('http-client')) as HttpClientEntry[]).map(
      (entry) => entry.payload.path ?? '',
    );
    expect(paths.some((path) => path.startsWith('/hook'))).toBe(false);
    expect(paths.some((path) => path.includes('__nestlens__'))).toBe(false);
  });
});
