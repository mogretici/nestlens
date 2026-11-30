/**
 * An application's exception filter provided as a request-scoped `APP_FILTER`.
 *
 * Nest keeps those apart from the global filters — `getGlobalRequestFilters()`
 * rather than `getGlobalFilters()` — and builds one per request, so the list
 * NestLens's filter reads to hand an exception on never holds them. Measured
 * here: whether the application's answer is still the application's, and
 * whether the failure is recorded once, on Express and on Fastify.
 */
import { describe, it, expect, afterEach, vi } from 'vitest';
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
  Scope,
} from '@nestjs/common';
import { APP_FILTER, HttpAdapterHost, NestFactory } from '@nestjs/core';
import { ExpressAdapter } from '@nestjs/platform-express';
import { FastifyAdapter } from '@nestjs/platform-fastify';
import request from 'supertest';
import { NestLensModule } from '../../nestlens.module';
import { CollectorService } from '../../core/collector.service';
import { STORAGE, StorageInterface } from '../../core/storage/storage.interface';
import { ExceptionEntry, RequestEntry } from '../../types';
import { ExceptionWatcher } from '../../watchers/exception.watcher';

/** The application's catch-all, made per request: everything answered 422. */
@Catch()
@Injectable({ scope: Scope.REQUEST })
class PerRequestFilter implements ExceptionFilter {
  constructor(private readonly adapterHost: HttpAdapterHost) {}

  catch(exception: unknown, host: ArgumentsHost): void {
    const status = exception instanceof BadRequestException ? 400 : 422;
    this.adapterHost.httpAdapter.reply(
      host.switchToHttp().getResponse(),
      { handledBy: 'the application' },
      status,
    );
  }
}

@Controller('scoped')
class ScopedController {
  @Get('throws')
  throws(): never {
    throw new Error('the warehouse is unreachable');
  }

  @Get('refused')
  refused(): never {
    throw new BadRequestException('sku is required');
  }
}

@Module({
  imports: [NestLensModule.forRoot({ enabled: true })],
  controllers: [ScopedController],
  providers: [{ provide: APP_FILTER, useClass: PerRequestFilter, scope: Scope.REQUEST }],
})
class ScopedModule {}

describe.each([
  ['Express', () => new ExpressAdapter()],
  ['Fastify', () => new FastifyAdapter()],
] as const)('a request-scoped application filter, on %s', (_name, adapter) => {
  vi.setConfig({ testTimeout: 30_000, hookTimeout: 30_000 });

  let app: INestApplication | undefined;

  afterEach(async () => {
    await app?.close();
    app = undefined;
  });

  const start = async (): Promise<INestApplication> => {
    const created = await NestFactory.create(ScopedModule, adapter(), { logger: false });
    await created.listen(0, '127.0.0.1');
    return created;
  };

  it("answers with the application's filter", async () => {
    app = await start();

    const thrown = await request(app.getHttpServer()).get('/scoped/throws');
    const refused = await request(app.getHttpServer()).get('/scoped/refused');

    expect([thrown.status, thrown.body]).toEqual([422, { handledBy: 'the application' }]);
    expect([refused.status, refused.body]).toEqual([400, { handledBy: 'the application' }]);
  });

  it('records the failure once, with the status it was answered with', async () => {
    app = await start();
    await request(app.getHttpServer()).get('/scoped/throws').expect(422);

    const storage = app.get<StorageInterface>(STORAGE);
    await vi.waitFor(
      async () => {
        await app!.get(CollectorService).flush();
        expect(await storage.find({ type: 'request' })).toHaveLength(1);
      },
      { timeout: 10_000, interval: 20 },
    );
    const exceptions = (await storage.find({ type: 'exception' })) as ExceptionEntry[];
    const [entry] = (await storage.find({ type: 'request' })) as RequestEntry[];

    expect(exceptions.map(({ payload }) => [payload.message, payload.status])).toEqual([
      ['the warehouse is unreachable', 422],
    ]);
    expect(entry.payload).toMatchObject({ statusCode: 422, failed: true });
  });
});

/**
 * Nest tries a request-scoped global filter before every other global one —
 * it appends them to the list it then reverses — so a catch-all of that kind
 * takes everything ahead of NestLens's filter. The watcher's status read the
 * global filters alone and said it was installed with nothing ahead of it.
 */
describe('the exception watcher, behind a request-scoped catch-all', () => {
  vi.setConfig({ testTimeout: 30_000, hookTimeout: 30_000 });

  let app: INestApplication | undefined;

  afterEach(async () => {
    await app?.close();
    app = undefined;
  });

  const statusWith = async (requestWatcher: boolean) => {
    @Module({
      imports: [
        NestLensModule.forRoot(
          requestWatcher ? { enabled: true } : { enabled: true, watchers: { request: false } },
        ),
      ],
      controllers: [ScopedController],
      providers: [{ provide: APP_FILTER, useClass: PerRequestFilter, scope: Scope.REQUEST }],
    })
    class StatusModule {}

    app = await NestFactory.create(StatusModule, new ExpressAdapter(), { logger: false });
    await app.init();
    return app.get(ExceptionWatcher).watcherStatus();
  };

  it('names it, and says what the request watcher records past it', async () => {
    expect(await statusWith(true)).toMatchObject({
      state: 'recording',
      reason: expect.stringMatching(/PerRequestFilter takes every exception/),
    });
  });

  it('says it is starved with the request watcher off', async () => {
    expect(await statusWith(false)).toMatchObject({
      state: 'waiting',
      reason: expect.stringContaining('PerRequestFilter'),
    });
  });
});
