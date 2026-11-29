/**
 * One exception entry per request, under an exception-mapping interceptor.
 *
 * Nest's documentation maps errors in an interceptor: `catchError(() =>
 * throwError(() => new BadGatewayException()))`. Provided as `APP_INTERCEPTOR`
 * in the root module it wraps NestLens's request watcher, which saw the
 * original `TypeError` and recorded it; the exception filter was then handed
 * the mapped `BadGatewayException` and recorded that as well. 0.20.3 recorded
 * one. The entry now records what the filter saw — what the client was
 * answered with — and keeps the original as its `cause`.
 */
import { describe, it, expect, beforeAll, afterAll, vi } from 'vitest';
import 'reflect-metadata';
import {
  BadGatewayException,
  CallHandler,
  Controller,
  ExecutionContext,
  Get,
  INestApplication,
  Injectable,
  Module,
  NestInterceptor,
} from '@nestjs/common';
import { APP_INTERCEPTOR, NestFactory } from '@nestjs/core';
import { ExpressAdapter } from '@nestjs/platform-express';
import { Observable, catchError, throwError } from 'rxjs';
import request from 'supertest';
import { NestLensModule } from '../../nestlens.module';
import { CollectorService } from '../../core/collector.service';
import { STORAGE, StorageInterface } from '../../core/storage/storage.interface';
import { ExceptionEntry } from '../../types';

@Injectable()
class ErrorsInterceptor implements NestInterceptor {
  intercept(_context: ExecutionContext, next: CallHandler): Observable<unknown> {
    return next.handle().pipe(catchError(() => throwError(() => new BadGatewayException())));
  }
}

@Controller('upstream')
class UpstreamController {
  @Get()
  fail(): never {
    throw new TypeError('the upstream answered garbage');
  }
}

type Order = 'APP_INTERCEPTOR in the root module' | 'useGlobalInterceptors';

const boot = async (order: Order): Promise<INestApplication> => {
  @Module({
    imports: [NestLensModule.forRoot({ enabled: true })],
    controllers: [UpstreamController],
    providers:
      order === 'APP_INTERCEPTOR in the root module'
        ? [{ provide: APP_INTERCEPTOR, useClass: ErrorsInterceptor }]
        : [],
  })
  class AppModule {}

  const app = await NestFactory.create(AppModule, new ExpressAdapter(), { logger: false });
  if (order === 'useGlobalInterceptors') app.useGlobalInterceptors(new ErrorsInterceptor());
  await app.listen(0, '127.0.0.1');
  return app;
};

describe.each(['APP_INTERCEPTOR in the root module', 'useGlobalInterceptors'] as const)(
  'an exception-mapping interceptor registered with %s',
  (order) => {
    vi.setConfig({ testTimeout: 30_000, hookTimeout: 30_000 });

    let app: INestApplication;

    beforeAll(async () => {
      app = await boot(order);
    });

    afterAll(async () => {
      await app?.close();
    });

    it('records one exception, the one the client was answered with', async () => {
      await request(app.getHttpServer()).get('/upstream').expect(502);
      await vi.waitFor(async () => {
        await app.get(CollectorService).flush();
        const entries = await app.get<StorageInterface>(STORAGE).find({ type: 'exception' });
        expect(entries.length).toBeGreaterThan(0);
      });
      await new Promise((resolve) => setTimeout(resolve, 100));
      await app.get(CollectorService).flush();

      const entries = await app.get<StorageInterface>(STORAGE).find({ type: 'exception' });
      const payloads = entries.map((entry) => entry.payload as ExceptionEntry['payload']);

      expect(payloads).toHaveLength(1);
      expect(payloads[0]).toMatchObject({ name: 'BadGatewayException', code: 502 });
      if (order === 'APP_INTERCEPTOR in the root module') {
        // The interceptor wraps NestLens's: the original is what it replaced.
        expect(payloads[0].cause).toMatchObject({
          name: 'TypeError',
          message: 'the upstream answered garbage',
        });
      }
    });
  },
);
