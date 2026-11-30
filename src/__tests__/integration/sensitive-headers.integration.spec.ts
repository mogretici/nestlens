/**
 * `security.dataMasking.sensitiveHeaders` masks headers, wherever an entry
 * records them.
 *
 * It was read and documented, and the masker built a matcher from it that
 * only the replay endpoint and the message watcher ever called. The request
 * watcher masked a fixed list of its own (`authorization`, `cookie`,
 * `set-cookie`, `x-api-key`, `x-auth-token`), the HTTP client and GraphQL
 * watchers each another, and the collector matched headers only by the body
 * and query terms. So:
 *
 * - `sensitiveHeaders: ['x-tenant-key']` stored every request's tenant key;
 * - a response's `Set-Cookie` — the session it hands out — was stored in the
 *   clear: the request watcher does not mask response headers, and `cookie`
 *   is not a body term;
 * - `x-csrf-token`, a built-in header term, was masked in a replay and
 *   nowhere else.
 */
import { describe, it, expect, beforeAll, afterAll } from 'vitest';
import { Controller, Get, INestApplication, Module, Res } from '@nestjs/common';
import { NestFactory } from '@nestjs/core';
import { ExpressAdapter } from '@nestjs/platform-express';
import request from 'supertest';
import type { Response } from 'express';
import { NestLensModule } from '../../nestlens.module';
import { CollectorService } from '../../core/collector.service';
import { DataMaskerService } from '../../core/data-masker.service';
import { ENTRY_PAYLOAD_SHAPES } from '../../core/entry-payload-shapes';
import { STORAGE, StorageInterface } from '../../core/storage/storage.interface';

const MARKER = 'MARKER-VALUE';

@Controller('headers')
class HeadersController {
  @Get()
  answer(@Res({ passthrough: true }) response: Response): { ok: true } {
    response.setHeader('Set-Cookie', `session=${MARKER}; HttpOnly`);
    response.setHeader('X-Tenant-Key', MARKER);
    response.setHeader('X-Request-Count', '3');
    return { ok: true };
  }
}

@Module({
  imports: [
    NestLensModule.forRoot({
      enabled: true,
      security: { dataMasking: { sensitiveHeaders: ['x-tenant-key'] } },
    }),
  ],
  controllers: [HeadersController],
})
class AppModule {}

describe('sensitiveHeaders, wherever headers are recorded', () => {
  let app: INestApplication;
  let storage: StorageInterface;

  beforeAll(async () => {
    app = await NestFactory.create(AppModule, new ExpressAdapter(), { logger: false });
    await app.listen(0, '127.0.0.1');
    storage = app.get<StorageInterface>(STORAGE);
  });

  afterAll(async () => {
    await app?.close();
  });

  it("masks a request's headers and its response's, by the configured and built-in terms", async () => {
    await request(app.getHttpServer())
      .get('/headers')
      .set('Authorization', `Bearer ${MARKER}`)
      .set('X-Tenant-Key', MARKER)
      .set('X-CSRF-Token', MARKER)
      .set('Accept-Language', 'tr-TR')
      .expect(200);
    await app.get(CollectorService).flush();

    const [entry] = await storage.find({ type: 'request', limit: 1 });
    const payload = entry.payload as {
      headers: Record<string, string>;
      responseHeaders: Record<string, string>;
    };

    expect(JSON.stringify(payload)).not.toContain(MARKER);
    expect(payload.headers['accept-language']).toBe('tr-TR');
    expect(payload.responseHeaders['x-request-count']).toBe('3');
  });

  it.each([
    [
      'http-client',
      { requestHeaders: { 'x-tenant-key': MARKER }, responseHeaders: { 'set-cookie': MARKER } },
    ],
    ['graphql', { headers: { 'x-tenant-key': MARKER, 'x-csrf-token': MARKER } }],
    ['message', { context: { headers: { 'x-tenant-key': MARKER } } }],
  ] as const)('masks the headers a %s entry records', (type, payload) => {
    const masked = new DataMaskerService({ sensitiveHeaders: ['x-tenant-key'] }).maskPayload(
      payload,
      ENTRY_PAYLOAD_SHAPES[type],
    );

    expect(JSON.stringify(masked)).not.toContain(MARKER);
  });

  it('does not reach a header name outside a header container', () => {
    // `cookie` was the example here until it became a body term as well.
    const masked = new DataMaskerService({ sensitiveHeaders: ['x-flavour'] }).maskPayload(
      { body: { 'x-flavour': 'chocolate chip' }, headers: { 'x-flavour': MARKER } },
      ENTRY_PAYLOAD_SHAPES.request,
    ) as { body: Record<string, string> };

    expect(masked.body['x-flavour']).toBe('chocolate chip');
    expect(JSON.stringify(masked)).not.toContain(MARKER);
  });
});
