/**
 * A failed request whose answer is still on its way when the application
 * closes is recorded, with the status it had.
 *
 * The request watcher waits for a failed request's answer, because the
 * application's filter decides its status and runs after the watcher. Nest
 * closes by running `onModuleDestroy` — the collector's final flush — before
 * it closes the HTTP server, so a request whose filter had not answered yet
 * was collected after that flush and never written.
 */
import { describe, it, expect, vi } from 'vitest';
import 'reflect-metadata';
import { ArgumentsHost, Catch, Controller, ExceptionFilter, Get, Module } from '@nestjs/common';
import { APP_FILTER, NestFactory } from '@nestjs/core';
import { ExpressAdapter } from '@nestjs/platform-express';
import { NestLensModule } from '../../nestlens.module';
import { NestLensConfig } from '../../nestlens.config';
import { STORAGE, StorageInterface } from '../../core/storage/storage.interface';
import { Entry, RequestEntry } from '../../types';

/** Answers a while after it is handed the exception, as a filter that logs remotely first. */
@Catch()
class SlowFilter implements ExceptionFilter {
  catch(_exception: unknown, host: ArgumentsHost): void {
    const response = host.switchToHttp().getResponse<{
      status(code: number): { json(body: unknown): void };
    }>();
    setTimeout(() => response.status(503).json({ later: true }), 300);
  }
}

@Controller('slow')
class SlowController {
  @Get()
  fail(): never {
    throw new Error('the upstream is down');
  }
}

const appModule = (config: NestLensConfig) => {
  @Module({
    imports: [NestLensModule.forRoot(config)],
    controllers: [SlowController],
    providers: [{ provide: APP_FILTER, useClass: SlowFilter }],
  })
  class AppModule {}

  return AppModule;
};

const CONFIGS: [string, NestLensConfig][] = [
  ['with no filter', { enabled: true }],
  [
    // `collect` buffers an entry only after an async `filter` has answered, so
    // the hold has to last until it has.
    'with an async filter',
    {
      enabled: true,
      filter: async () => {
        await new Promise((resolve) => setTimeout(resolve, 5));
        return true;
      },
    },
  ],
];

describe('a failed request at shutdown', () => {
  vi.setConfig({ testTimeout: 30_000, hookTimeout: 30_000 });

  it.each(CONFIGS)(
    'is written by the final flush, at the thrown status, %s',
    async (_name, config) => {
      const app = await NestFactory.create(appModule(config), new ExpressAdapter(), {
        logger: false,
      });
      await app.listen(0, '127.0.0.1');
      const storage = app.get<StorageInterface>(STORAGE);
      const saved: Entry[] = [];
      const saveBatch = storage.saveBatch.bind(storage);
      vi.spyOn(storage, 'saveBatch').mockImplementation(async (entries) => {
        saved.push(...entries);
        return saveBatch(entries);
      });

      const answer = fetch(`${await app.getUrl()}/slow`).catch(() => undefined);
      await new Promise((resolve) => setTimeout(resolve, 50));
      await app.close();
      await answer;

      const requests = saved.filter((entry): entry is RequestEntry => entry.type === 'request');
      expect(requests).toHaveLength(1);
      // Not answered yet when the flush ran: the status the handler threw.
      expect(requests[0].payload).toMatchObject({ path: '/slow', statusCode: 500, failed: true });
    },
  );
});
