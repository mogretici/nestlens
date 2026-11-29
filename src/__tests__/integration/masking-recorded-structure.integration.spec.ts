/**
 * Masking terms against what the watchers actually record.
 *
 * Two defects the collector-level specs could not see, because both live in
 * objects a watcher builds:
 *
 * - `security.dataMasking.sensitiveUserFields` was read, documented and never
 *   applied: the masker had `maskUserInfo` and nothing called it, so
 *   `sensitiveUserFields: ['email']` stored every signed-in user's address.
 * - Structure NestLens puts inside a container — a failed request's
 *   `responseBody: { error, name }`, a truncated payload's
 *   `{ _truncated, _size }` — was matched by name like the application's own
 *   fields, so `name` hid which exception failed the request and `size` hid how
 *   large the dropped body was.
 *
 * Over real HTTP, through `NestLensModule.forRoot`, because the watchers and
 * the module's wiring of `security.dataMasking` are what is being measured.
 */
import { describe, it, expect, beforeAll, afterAll } from 'vitest';
import {
  Body,
  Controller,
  Get,
  INestApplication,
  MiddlewareConsumer,
  Module,
  NestModule,
  Post,
  ServiceUnavailableException,
} from '@nestjs/common';
import { NestFactory } from '@nestjs/core';
import { ExpressAdapter } from '@nestjs/platform-express';
import request from 'supertest';
import type { NextFunction, Request, Response } from 'express';
import { NestLensModule } from '../../nestlens.module';
import { GateWatcher } from '../../watchers/gate.watcher';
import { CollectorService } from '../../core/collector.service';
import { STORAGE, StorageInterface } from '../../core/storage/storage.interface';
import { Entry } from '../../types';

const REDACTED = '***REDACTED***';

const SIGNED_IN = { id: 7, name: 'Ada', email: 'ada@example.test', phone: '+15550100' };

@Controller('otp')
class OtpController {
  constructor(private readonly gates: GateWatcher) {}

  @Get('fail')
  fail(): never {
    throw new ServiceUnavailableException('upstream down');
  }

  @Post('echo')
  echo(@Body() body: unknown): unknown {
    return body;
  }

  @Get('gate')
  gate(): { ok: true } {
    this.gates.trackCheck('otp', 'verify', { id: 3, type: 'OtpCode' }, true, SIGNED_IN);
    return { ok: true };
  }
}

@Module({
  imports: [
    NestLensModule.forRoot({
      enabled: true,
      watchers: { request: { maxBodySize: 40 }, gate: true },
      security: {
        dataMasking: {
          // Contained in `name` and `_size` without naming them: the substring
          // rule reaches the application's fields and not NestLens's.
          sensitiveParams: ['nam', 'siz'],
          sensitiveUserFields: ['email', 'phone'],
        },
      },
    }),
  ],
  controllers: [OtpController],
})
class AppModule implements NestModule {
  configure(consumer: MiddlewareConsumer): void {
    consumer
      .apply((req: Request & { user?: unknown }, _res: Response, next: NextFunction) => {
        req.user = { ...SIGNED_IN };
        next();
      })
      .forRoutes('*');
  }
}

describe('masking what the watchers record', () => {
  let app: INestApplication;
  let storage: StorageInterface;

  const latest = async (type: Entry['type'], path?: string): Promise<Record<string, unknown>> => {
    await app.get(CollectorService).flush();
    const entries = await storage.find({ type, limit: 50 });
    const found = entries.find(
      (entry) => !path || (entry.payload as { path?: string }).path === path,
    );
    if (!found) throw new Error(`no ${type} entry${path ? ` for ${path}` : ''}`);
    return found.payload as Record<string, unknown>;
  };

  beforeAll(async () => {
    app = await NestFactory.create(AppModule, new ExpressAdapter(), { logger: false });
    await app.listen(0, '127.0.0.1');
    storage = app.get<StorageInterface>(STORAGE);
  });

  afterAll(async () => {
    await app?.close();
  });

  describe('sensitiveUserFields', () => {
    it("masks the configured fields of a request's user", async () => {
      await request(app.getHttpServer()).post('/otp/echo').send({ ok: 1 });

      const payload = await latest('request', '/otp/echo');

      expect(payload.user).toEqual({ id: 7, name: REDACTED, email: REDACTED });
    });

    it("masks the user's details a gate check records", async () => {
      await request(app.getHttpServer()).get('/otp/gate');

      const payload = await latest('gate');

      expect(payload.context).toMatchObject({ userEmail: REDACTED, userName: REDACTED });
    });
  });

  describe('structure NestLens builds inside a container', () => {
    it("keeps a failed request's error and exception name", async () => {
      await request(app.getHttpServer()).get('/otp/fail');

      const payload = await latest('request', '/otp/fail');

      expect(payload.statusCode).toBe(503);
      expect(payload.responseBody).toEqual({
        error: 'upstream down',
        name: 'ServiceUnavailableException',
      });
    });

    it('keeps the size of a body too large to record', async () => {
      const body = { note: 'x'.repeat(100) };
      await request(app.getHttpServer()).post('/otp/echo').send(body);

      const payload = await latest('request', '/otp/echo');

      expect(payload.body).toEqual({ _truncated: true, _size: JSON.stringify(body).length });
    });

    it('still masks what the application sent, by the same terms', async () => {
      await request(app.getHttpServer()).post('/otp/echo').send({ name: 'n', size: 1 });

      const payload = await latest('request', '/otp/echo');

      expect(payload.body).toEqual({ name: REDACTED, size: REDACTED });
      expect(payload.responseBody).toEqual({ name: REDACTED, size: REDACTED });
    });
  });
});
