/**
 * NestLens's exception filter never changes what the application answers,
 * and records the exception whatever order the filters are in.
 *
 * Nest tries global filters last-registered first, and stops at the first
 * whose `@Catch()` matches. Measured on a production deployment and here:
 *
 * - an application's catch-all provided as `APP_FILTER` in its root module is
 *   registered before NestLens's, so NestLens's was tried first and answered
 *   with Nest's default — a 500 — where the application's filter answers 422;
 * - one passed to `app.useGlobalFilters()` is registered after, so it took
 *   every exception and NestLens recorded none.
 *
 * NestLens's filter now hands the exception on to the filter Nest would have
 * chosen without it, and the request watcher records what a handler threw
 * before any filter runs.
 */
import { describe, it, expect, beforeAll, afterAll, vi } from 'vitest';
import 'reflect-metadata';
import {
  ArgumentsHost,
  BadRequestException,
  CanActivate,
  Catch,
  Controller,
  ExceptionFilter,
  Get,
  INestApplication,
  Injectable,
  Module,
  Type,
  UseFilters,
  UseGuards,
} from '@nestjs/common';
import { APP_FILTER, NestFactory } from '@nestjs/core';
import { ExpressAdapter } from '@nestjs/platform-express';
import { FastifyAdapter } from '@nestjs/platform-fastify';
import request from 'supertest';
import { NestLensModule } from '../../nestlens.module';
import { CollectorService } from '../../core/collector.service';
import { STORAGE, StorageInterface } from '../../core/storage/storage.interface';
import { ExceptionEntry } from '../../types';

interface Reply {
  status(code: number): { send(body: unknown): void };
}

/** The application's catch-all: every exception answered as it decides. */
@Catch()
class AllExceptionsFilter implements ExceptionFilter {
  catch(_exception: unknown, host: ArgumentsHost): void {
    host.switchToHttp().getResponse<Reply>().status(422).send({ handled: 'all' });
  }
}

/** A filter of the application's for one kind of exception only. */
@Catch(BadRequestException)
class BadRequestFilter implements ExceptionFilter {
  catch(_exception: unknown, host: ArgumentsHost): void {
    host.switchToHttp().getResponse<Reply>().status(400).send({ handled: 'bad-request' });
  }
}

@Injectable()
class RefusingGuard implements CanActivate {
  canActivate(): boolean {
    throw new Error('the session store is down');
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

  @Get('guarded')
  @UseGuards(RefusingGuard)
  guarded(): { ok: true } {
    return { ok: true };
  }

  @Get('own-filter')
  @UseFilters(new AllExceptionsFilter())
  ownFilter(): never {
    throw new Error('answered by the method');
  }
}

type Registration = 'APP_FILTER in the root module' | 'useGlobalFilters' | 'none';

const moduleWith = (filter: Type<ExceptionFilter> | undefined, registration: Registration) => {
  @Module({
    imports: [NestLensModule.forRoot({ enabled: true })],
    controllers: [ShopController],
    providers:
      filter && registration === 'APP_FILTER in the root module'
        ? [{ provide: APP_FILTER, useClass: filter }]
        : [],
  })
  class AppModule {}

  return AppModule;
};

const ADAPTERS = [
  ['Express', () => new ExpressAdapter()],
  ['Fastify', () => new FastifyAdapter()],
] as const;

const boot = async (
  adapter: () => ExpressAdapter | FastifyAdapter,
  filter: Type<ExceptionFilter> | undefined,
  registration: Registration,
): Promise<INestApplication> => {
  const app = await NestFactory.create(moduleWith(filter, registration), adapter(), {
    logger: false,
  });
  if (filter && registration === 'useGlobalFilters') app.useGlobalFilters(new filter());
  await app.listen(0, '127.0.0.1');
  return app;
};

const exceptions = async (app: INestApplication): Promise<ExceptionEntry['payload'][]> => {
  await app.get(CollectorService).flush();
  const entries = await app.get<StorageInterface>(STORAGE).find({ type: 'exception', limit: 50 });
  return entries.map((entry) => entry.payload as ExceptionEntry['payload']);
};

describe.each(ADAPTERS)('the exception filter chain on %s', (_name, adapter) => {
  vi.setConfig({ testTimeout: 30_000, hookTimeout: 30_000 });

  describe.each(['APP_FILTER in the root module', 'useGlobalFilters'] as const)(
    'an application catch-all registered with %s',
    (registration) => {
      let app: INestApplication;

      beforeAll(async () => {
        app = await boot(adapter, AllExceptionsFilter, registration);
      });

      afterAll(async () => {
        await app?.close();
      });

      it("answers as the application's filter does, and records the exception once", async () => {
        const answer = await request(app.getHttpServer()).get('/shop/throws');

        expect(answer.status).toBe(422);
        expect(answer.body).toEqual({ handled: 'all' });
        expect(
          (await exceptions(app)).filter(
            (entry) => entry.message === 'the payment provider timed out',
          ),
        ).toHaveLength(1);
      });

      it("answers a guard's exception as the application's filter does", async () => {
        const answer = await request(app.getHttpServer()).get('/shop/guarded');

        expect(answer.status).toBe(422);
        expect(answer.body).toEqual({ handled: 'all' });

        // A guard runs before any interceptor: recorded only where Nest hands
        // it to NestLens's filter first, which is the root-module APP_FILTER.
        const recorded = (await exceptions(app)).filter(
          (entry) => entry.message === 'the session store is down',
        );
        expect(recorded).toHaveLength(registration === 'useGlobalFilters' ? 0 : 1);
      });
    },
  );

  describe('a filter of the application for one exception type, in the root module', () => {
    let app: INestApplication;

    beforeAll(async () => {
      app = await boot(adapter, BadRequestFilter, 'APP_FILTER in the root module');
    });

    afterAll(async () => {
      await app?.close();
    });

    it('answers the type it catches', async () => {
      const answer = await request(app.getHttpServer()).get('/shop/bad-request');

      expect(answer.status).toBe(400);
      expect(answer.body).toEqual({ handled: 'bad-request' });
    });

    it('answers anything else as Nest would, and records it', async () => {
      const answer = await request(app.getHttpServer()).get('/shop/throws');

      expect(answer.status).toBe(500);
      expect(answer.body).toEqual({ statusCode: 500, message: 'Internal server error' });
      expect(
        (await exceptions(app)).filter(
          (entry) => entry.message === 'the payment provider timed out',
        ),
      ).toHaveLength(1);
    });
  });

  describe('no filter of the application', () => {
    let app: INestApplication;

    beforeAll(async () => {
      app = await boot(adapter, undefined, 'none');
    });

    afterAll(async () => {
      await app?.close();
    });

    it("answers as Nest would, and records a handler's exception once", async () => {
      const answer = await request(app.getHttpServer()).get('/shop/throws');

      expect(answer.status).toBe(500);
      expect(
        (await exceptions(app)).filter(
          (entry) => entry.message === 'the payment provider timed out',
        ),
      ).toHaveLength(1);
    });

    it("records an exception a method's own filter answers", async () => {
      const answer = await request(app.getHttpServer()).get('/shop/own-filter');

      expect(answer.status).toBe(422);
      expect(
        (await exceptions(app)).filter((entry) => entry.message === 'answered by the method'),
      ).toHaveLength(1);
    });

    it("records a guard's exception, which only the filter sees", async () => {
      const answer = await request(app.getHttpServer()).get('/shop/guarded');

      expect(answer.status).toBe(500);
      expect(
        (await exceptions(app)).filter((entry) => entry.message === 'the session store is down'),
      ).toHaveLength(1);
    });
  });
});
