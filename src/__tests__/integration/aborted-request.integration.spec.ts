/**
 * A request whose caller left before it failed is recorded when it fails.
 *
 * The request watcher waits for a failed request's answer, up to five
 * seconds, because the application's filter decides its status and runs
 * after the watcher. It listened for the response's `finish` and `close` —
 * and a caller that gives up first has closed the connection before the
 * handler throws, so both had already fired and the watcher sat out the five
 * seconds. Measured by an application on 0.21.0: every aborted request was
 * held about 5 s before it was recorded. No answer can go out on a closed
 * connection, so it is recorded at once with the thrown value's status.
 */
import { describe, it, expect, afterEach, vi } from 'vitest';
import 'reflect-metadata';
import { Controller, Get, INestApplication, Module } from '@nestjs/common';
import { NestFactory } from '@nestjs/core';
import { ExpressAdapter } from '@nestjs/platform-express';
import { FastifyAdapter } from '@nestjs/platform-fastify';
import { request as httpRequest } from 'http';
import { AddressInfo } from 'net';
import { NestLensModule } from '../../nestlens.module';
import { CollectorService } from '../../core/collector.service';
import { STORAGE, StorageInterface } from '../../core/storage/storage.interface';
import { ExceptionEntry, RequestEntry } from '../../types';

const LEAVES_AFTER_MS = 50;
const FAILS_AFTER_MS = 250;

let thrownAt = 0;

@Controller('late')
class LateController {
  @Get()
  async fail(): Promise<never> {
    await new Promise((resolve) => setTimeout(resolve, FAILS_AFTER_MS));
    thrownAt = Date.now();
    throw new Error('failed after its caller left');
  }
}

@Module({
  imports: [NestLensModule.forRoot({ enabled: true })],
  controllers: [LateController],
})
class LateModule {}

/** Sends a request and gives up on it before the handler fails. */
const abandon = (port: number): Promise<void> =>
  new Promise((resolve) => {
    const sent = httpRequest({ host: '127.0.0.1', port, path: '/late' });
    sent.on('error', () => resolve());
    sent.end();
    setTimeout(() => {
      sent.destroy();
      resolve();
    }, LEAVES_AFTER_MS);
  });

describe.each([
  ['Express', () => new ExpressAdapter()],
  ['Fastify', () => new FastifyAdapter()],
] as const)('a request abandoned before it fails, on %s', (_name, adapter) => {
  vi.setConfig({ testTimeout: 30_000, hookTimeout: 30_000 });

  let app: INestApplication | undefined;

  afterEach(async () => {
    await app?.close();
    app = undefined;
  });

  it('is recorded when it fails, not seconds later', async () => {
    app = await NestFactory.create(LateModule, adapter(), { logger: false });
    await app.listen(0, '127.0.0.1');
    thrownAt = 0;

    await abandon((app.getHttpServer().address() as AddressInfo).port);

    const collector = app.get(CollectorService);
    const storage = app.get<StorageInterface>(STORAGE);
    let recordedAt = 0;
    await vi.waitFor(
      async () => {
        await collector.flush();
        const [entry] = (await storage.find({ type: 'request', limit: 10 })) as RequestEntry[];
        expect(entry).toBeDefined();
        recordedAt = Date.now();
      },
      { timeout: 10_000, interval: 10 },
    );

    expect(thrownAt).toBeGreaterThan(0);
    expect(recordedAt - thrownAt).toBeLessThan(1_000);

    const [request] = (await storage.find({ type: 'request', limit: 10 })) as RequestEntry[];
    expect(request.payload).toMatchObject({ path: '/late', statusCode: 500, failed: true });
    const exceptions = (await storage.find({ type: 'exception', limit: 10 })) as ExceptionEntry[];
    expect(exceptions.map((entry) => entry.payload.message)).toEqual([
      'failed after its caller left',
    ]);
  });
});
