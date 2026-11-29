/**
 * An HTTP exception entry carries the status its request was answered with.
 *
 * A guard throws before any interceptor runs, so the request watcher never
 * sees it and NestLens's filter records it alone, after answering: the status
 * is read from the response that went out, on Express's response and on
 * Fastify's reply alike — not taken from the thrown value, which an
 * application's filter may answer otherwise.
 */
import { describe, it, expect, afterEach, vi } from 'vitest';
import 'reflect-metadata';
import {
  ArgumentsHost,
  CanActivate,
  Catch,
  Controller,
  ExceptionFilter,
  ForbiddenException,
  Get,
  INestApplication,
  Injectable,
  Module,
  UseGuards,
} from '@nestjs/common';
import { APP_FILTER, HttpAdapterHost, NestFactory } from '@nestjs/core';
import { ExpressAdapter } from '@nestjs/platform-express';
import { FastifyAdapter } from '@nestjs/platform-fastify';
import request from 'supertest';
import { NestLensModule } from '../../nestlens.module';
import { CollectorService } from '../../core/collector.service';
import { STORAGE, StorageInterface } from '../../core/storage/storage.interface';
import { ExceptionEntry } from '../../types';

class RefusingGuard implements CanActivate {
  canActivate(): boolean {
    throw new ForbiddenException();
  }
}

class MaintenanceError extends Error {}

class ClosedGuard implements CanActivate {
  canActivate(): boolean {
    throw new MaintenanceError('closed for maintenance');
  }
}

/** The application's answer to its own error; Nest tries NestLens's filter first. */
@Catch(MaintenanceError)
@Injectable()
class MaintenanceFilter implements ExceptionFilter {
  constructor(private readonly adapterHost: HttpAdapterHost) {}

  catch(_exception: MaintenanceError, host: ArgumentsHost): void {
    this.adapterHost.httpAdapter.reply(host.switchToHttp().getResponse(), { closed: true }, 503);
  }
}

class BrokenGuard implements CanActivate {
  canActivate(): boolean {
    throw new Error('the session store is down');
  }
}

@Controller('guarded')
class GuardedController {
  @Get('refused')
  @UseGuards(RefusingGuard)
  refused(): string {
    return 'unreachable';
  }

  @Get('closed')
  @UseGuards(ClosedGuard)
  closed(): string {
    return 'unreachable';
  }

  @Get('broken')
  @UseGuards(BrokenGuard)
  broken(): string {
    return 'unreachable';
  }
}

@Module({
  imports: [NestLensModule.forRoot({ enabled: true })],
  controllers: [GuardedController],
  providers: [{ provide: APP_FILTER, useClass: MaintenanceFilter }],
})
class GuardedModule {}

describe.each([
  ['Express', () => new ExpressAdapter()],
  ['Fastify', () => new FastifyAdapter()],
] as const)('an exception a guard throws, on %s', (_name, adapter) => {
  vi.setConfig({ testTimeout: 30_000, hookTimeout: 30_000 });

  let app: INestApplication | undefined;

  afterEach(async () => {
    await app?.close();
    app = undefined;
  });

  it('is recorded with the status the request was answered with', async () => {
    app = await NestFactory.create(GuardedModule, adapter(), { logger: false });
    await app.listen(0, '127.0.0.1');

    await request(app.getHttpServer()).get('/guarded/refused').expect(403);
    await request(app.getHttpServer()).get('/guarded/broken').expect(500);
    await request(app.getHttpServer()).get('/guarded/closed').expect(503);

    const storage = app.get<StorageInterface>(STORAGE);
    await vi.waitFor(
      async () => {
        await app!.get(CollectorService).flush();
        expect(await storage.find({ type: 'exception' })).toHaveLength(3);
      },
      { timeout: 10_000, interval: 20 },
    );
    const exceptions = (await storage.find({ type: 'exception' })) as ExceptionEntry[];
    expect(
      Object.fromEntries(exceptions.map(({ payload }) => [payload.request?.url, payload.status])),
    ).toEqual({ '/guarded/refused': 403, '/guarded/broken': 500, '/guarded/closed': 503 });
  });
});
