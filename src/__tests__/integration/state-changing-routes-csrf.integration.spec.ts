/**
 * Every API route that changes something refuses a request another site made.
 *
 * NestLensGuard decides who may use the API, and often lets a browser through
 * on its own: an IP whitelist, a `canAccess` reading a session cookie. A page
 * on any other site could then make that browser send
 * `<form method="post" action=".../recording/pause">` — no preflight, no
 * script, cookies attached — and recording stopped, or pruning ran, or every
 * entry was deleted (with `app.enableCors()`, a cross-site fetch reaches the
 * DELETE and PATCH routes too). Only replay was behind SameOriginGuard.
 *
 * So each one is tried the way such a page would: urlencoded, no body,
 * `Sec-Fetch-Site: cross-site` from a current browser and an `Origin` alone
 * from an older one. And the callers that must keep working: the dashboard
 * (same-origin), a script with no browser headers, and nestlens-mcp's write
 * tools.
 */
import { describe, it, expect, beforeAll, afterAll, vi } from 'vitest';
import 'reflect-metadata';
import { INestApplication, Module } from '@nestjs/common';
import { NestFactory } from '@nestjs/core';
import { ExpressAdapter } from '@nestjs/platform-express';
import request from 'supertest';
import { AddressInfo } from 'net';
import { NestLensModule } from '../../nestlens.module';
import { CollectorService } from '../../core/collector.service';
import { STORAGE, StorageInterface } from '../../core/storage/storage.interface';
import { DEFAULT_CONFIG, NESTLENS_API_PREFIX } from '../../nestlens.config';
import { toBaseHref } from '../../api/route-path';
import { NestLensClient } from '../../mcp/client';

@Module({ imports: [NestLensModule.forRoot({ watchers: { request: true } })] })
class AppModule {}

const MOUNT = toBaseHref(DEFAULT_CONFIG.path);
const API = `${MOUNT}/${NESTLENS_API_PREFIX}/api`;

type Method = 'post' | 'patch' | 'delete';

/** Every state-changing route, with a body where it takes one. */
const ROUTES: [Method, string, Record<string, unknown> | undefined][] = [
  ['post', '/recording/pause', { reason: 'x' }],
  ['post', '/recording/resume', undefined],
  ['post', '/pruning/run', undefined],
  ['delete', '/entries', undefined],
  ['patch', '/entries/:id/resolve', undefined],
  ['patch', '/entries/:id/unresolve', undefined],
  ['post', '/tags/entry/:id', { tags: ['A'] }],
  ['delete', '/tags/entry/:id', { tags: ['A'] }],
  ['post', '/tags/monitored', { tag: 'WATCH' }],
  ['delete', '/tags/monitored/WATCH', undefined],
];

describe('state-changing API routes and cross-site requests', () => {
  vi.setConfig({ testTimeout: 30_000, hookTimeout: 30_000 });

  let app: INestApplication;
  let entryId: number;

  beforeAll(async () => {
    app = await NestFactory.create(AppModule, new ExpressAdapter(), { logger: false });
    await app.listen(0, '127.0.0.1');
  });

  afterAll(async () => {
    await app?.close();
  });

  /** A fresh entry, so a DELETE /entries earlier leaves the next route something to act on. */
  const seed = async (): Promise<number> => {
    const collector = app.get(CollectorService);
    // A paused collector records nothing; what paused it is asserted elsewhere.
    collector.resume();
    const saved = await collector.collectImmediate('log', { level: 'log', message: 'seed' });
    return saved!.id!;
  };

  const send = (method: Method, path: string) =>
    request(app.getHttpServer())[method](`${API}${path}`);

  describe.each([
    [
      'a current browser on another site',
      { 'Sec-Fetch-Site': 'cross-site', Origin: 'https://evil.example' },
    ],
    ['an older browser on another site', { Origin: 'https://evil.example' }],
  ])('a form posted from %s', (_who, headers) => {
    it.each(ROUTES.map(([method, path]) => [method.toUpperCase(), path, method] as const))(
      'refuses %s %s',
      async (_label, path, method) => {
        const id = await seed();
        const response = await send(method, path.replace(':id', String(id)))
          .set(headers)
          .set('Content-Type', 'application/x-www-form-urlencoded')
          .send('');

        expect([403, 415]).toContain(response.status);
      },
    );

    it('leaves recording running', async () => {
      await send('post', '/recording/pause')
        .set(headers)
        .set('Content-Type', 'application/x-www-form-urlencoded')
        .send('reason=csrf');

      expect(app.get(CollectorService).getRecordingStatus().isPaused).toBe(false);
    });
  });

  it('refuses a same-origin request whose body is not JSON', async () => {
    const response = await send('post', '/tags/monitored')
      .set('Sec-Fetch-Site', 'same-origin')
      .set('Content-Type', 'text/plain')
      .send(JSON.stringify({ tag: 'X' }));

    expect(response.status).toBe(415);
  });

  describe('callers that keep working', () => {
    it.each([
      ['the dashboard, same-origin', { 'Sec-Fetch-Site': 'same-origin' }],
      ['a script, with no browser headers', {}],
      ['an older browser on the dashboard itself', 'origin'],
    ] as const)('%s', async (_who, extra) => {
      const { port } = app.getHttpServer().address() as AddressInfo;
      const headers =
        extra === 'origin'
          ? { Origin: `http://127.0.0.1:${port}` }
          : (extra as Record<string, string>);

      for (const [method, path, body] of ROUTES) {
        entryId = await seed();
        const call = send(method, path.replace(':id', String(entryId))).set(headers);
        const response = body
          ? await call.set('Content-Type', 'application/json').send(body)
          : await call;

        expect([200, 201], `${method.toUpperCase()} ${path}`).toContain(response.status);
      }
      app.get(CollectorService).resume();
    });

    it("nestlens-mcp's write tools", async () => {
      const { port } = app.getHttpServer().address() as AddressInfo;
      const client = new NestLensClient({ baseUrl: `http://127.0.0.1:${port}${MOUNT}` });
      const tools = (await client.manifest()).tools;
      const tool = (name: string) => {
        const found = tools.find((candidate) => candidate.name === name);
        if (!found) throw new Error(`no tool ${name}`);
        return found;
      };

      await client.invoke(tool('pause_recording'), { reason: 'from an agent' });
      expect(app.get(CollectorService).getRecordingStatus().isPaused).toBe(true);
      await client.invoke(tool('resume_recording'));
      expect(app.get(CollectorService).getRecordingStatus().isPaused).toBe(false);

      const id = await seed();
      await client.invoke(tool('add_tags_to_entry'), { id, tags: ['AGENT'] });
      expect(await app.get<StorageInterface>(STORAGE).getEntryTags(id)).toContain('AGENT');
    });
  });
});
