/**
 * The `failures-only` preset under an application's own catch-all filter.
 *
 * Measured on a production deployment: an application with a global
 * `@Catch()` filter of its own and `preset: 'failures-only'` kept no record of
 * the requests that threw. Its filter is ahead of NestLens's exception
 * watcher, which never sees an exception, so the request entry is the only
 * record — and the preset keeps a request only when its status is 5xx.
 *
 * A request that threw is a failure however the application's filter
 * answered it, and is kept — with the status the filter answered, which the
 * request watcher used to replace with the thrown value's.
 *
 * A guard or a middleware that throws does so before any interceptor runs,
 * so the request watcher never sees that request; with the application's
 * filter ahead of NestLens's, nothing records it. A pipe runs inside the
 * handler the interceptors wrap, and is seen.
 */
import { describe, it, expect, beforeAll, afterAll, vi } from 'vitest';
import 'reflect-metadata';
import {
  ArgumentsHost,
  BadRequestException,
  Catch,
  Controller,
  ExceptionFilter,
  Get,
  INestApplication,
  Injectable,
  Module,
  Param,
  PipeTransform,
} from '@nestjs/common';
import { NestFactory } from '@nestjs/core';
import { ExpressAdapter } from '@nestjs/platform-express';
import type { Response } from 'express';
import request from 'supertest';
import { NestLensModule } from '../../nestlens.module';
import { CollectorService } from '../../core/collector.service';
import { STORAGE, StorageInterface } from '../../core/storage/storage.interface';
import { ExceptionEntry, RequestEntry } from '../../types';

/** The application's own catch-all: every exception answered as it decides. */
@Catch()
class AllExceptionsFilter implements ExceptionFilter {
  catch(exception: unknown, host: ArgumentsHost): void {
    const response = host.switchToHttp().getResponse<Response>();
    const status = exception instanceof BadRequestException ? 400 : 422;
    response.status(status).json({ handled: true });
  }
}

/** A pipe that fails the way a broken one does: not with an HttpException. */
@Injectable()
class RefusingPipe implements PipeTransform {
  transform(): never {
    throw new Error('the catalogue lookup failed');
  }
}

@Controller('shop')
class ShopController {
  @Get('ok')
  ok(): { ok: true } {
    return { ok: true };
  }

  @Get('throws')
  throws(): never {
    throw new Error('the payment provider timed out');
  }

  @Get('bad-request')
  badRequest(): never {
    throw new BadRequestException('sku is required');
  }

  @Get('upstream')
  upstream(): never {
    // What an AxiosError looks like to a filter: an Error carrying the
    // upstream's status. Not an HttpException: the handler did not answer.
    throw Object.assign(new Error('Request failed with status code 404'), { status: 404 });
  }

  @Get('piped/:sku')
  piped(@Param('sku', RefusingPipe) sku: string): string {
    return sku;
  }
}

@Module({
  imports: [NestLensModule.forRoot({ preset: 'failures-only' })],
  controllers: [ShopController],
})
class ShopModule {}

describe('failures-only under an application catch-all filter', () => {
  vi.setConfig({ testTimeout: 30_000, hookTimeout: 30_000 });

  let app: INestApplication;

  beforeAll(async () => {
    app = await NestFactory.create(ShopModule, new ExpressAdapter(), { logger: false });
    // Ahead of NestLens's exception watcher, as the deployment's was.
    app.useGlobalFilters(new AllExceptionsFilter());
    await app.listen(0, '127.0.0.1');
  });

  afterAll(async () => {
    await app?.close();
  });

  const kept = async (path: string): Promise<RequestEntry[]> => {
    await app.get(CollectorService).flush();
    const requests = (await app
      .get<StorageInterface>(STORAGE)
      .find({ type: 'request', limit: 100 })) as RequestEntry[];
    return requests.filter((entry) => entry.payload.path === path);
  };

  it('keeps a request whose handler threw, though the filter answered 422', async () => {
    await request(app.getHttpServer()).get('/shop/throws').expect(422);

    const [entry] = await kept('/shop/throws');
    expect(entry?.payload).toMatchObject({ statusCode: 422, failed: true });
  });

  it('keeps a request a pipe failed: pipes run inside the interceptors', async () => {
    await request(app.getHttpServer()).get('/shop/piped/42').expect(422);

    const [entry] = await kept('/shop/piped/42');
    expect(entry?.payload).toMatchObject({ statusCode: 422, failed: true });
  });

  it('keeps a request that threw an error carrying a 4xx status, which is not an HttpException', async () => {
    await request(app.getHttpServer()).get('/shop/upstream').expect(422);

    const [entry] = await kept('/shop/upstream');
    expect(entry?.payload).toMatchObject({ statusCode: 422, failed: true });
  });

  // Exceptions go by the rule a failures webhook pages by: kept when the
  // request was answered 5xx. A handler's throw the filter answered 422 is
  // kept as its request — `failed: true`, with the error's name and message —
  // and its exception, like a deliberate 400's, is not.
  it('keeps no exception a request was answered below 500 for', async () => {
    await request(app.getHttpServer()).get('/shop/throws').expect(422);
    await request(app.getHttpServer()).get('/shop/bad-request').expect(400);
    await app.get(CollectorService).flush();

    const exceptions = (await app
      .get<StorageInterface>(STORAGE)
      .find({ type: 'exception', limit: 100 })) as ExceptionEntry[];
    expect(exceptions.map((entry) => entry.payload.request?.url)).toEqual([]);

    const [thrown] = await kept('/shop/throws');
    expect(thrown?.payload).toMatchObject({
      statusCode: 422,
      failed: true,
      responseBody: { error: 'the payment provider timed out', name: 'Error' },
    });
  });

  it('leaves out a request that succeeded, and a deliberate 4xx', async () => {
    await request(app.getHttpServer()).get('/shop/ok').expect(200);
    await request(app.getHttpServer()).get('/shop/bad-request').expect(400);

    expect(await kept('/shop/ok')).toEqual([]);
    expect(await kept('/shop/bad-request')).toEqual([]);
  });
});
