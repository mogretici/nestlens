/**
 * What an HTTP route's failure pages, on a `'failures'` webhook.
 *
 * Measured by an application on 0.21.0, with a catch-all exception filter of
 * its own ahead of NestLens's: one 5xx paged twice — the request entry and
 * the exception entry the request watcher now records past that filter — and
 * a `BadRequestException` paged at all, because every exception entry counted
 * as a failure. On 0.20.3 neither page existed, since no exception entry was
 * recorded past the application's filter.
 *
 * A failed request is one failure, however many entries record it, and what
 * the client was answered decides whether it is one: a 5xx pages once, a 4xx
 * does not. Three filter orders are measured — the application's filter
 * ahead of NestLens's, NestLens's alone, and the application's behind
 * NestLens's answering a moment later — against a local stand-in for the
 * webhook, with the throttle the application configured.
 *
 * Each runs without a logger and with one of the application's own, which
 * NestLens records: Nest's `ExceptionsHandler` and a catch-all filter log a
 * 5xx at `error`, under the request's id, and on 0.21.0 that line paged a
 * second time, as "New log entry".
 *
 * 0.20.3, measured with this file: the application's filter ahead paged once
 * for a 5xx, never for a 400, and once for the 404 (the request was stored
 * with the thrown value's 500); NestLens's alone paged twice for a 5xx and
 * once for a 400.
 */
import { describe, it, expect, beforeEach, afterEach, vi } from 'vitest';
import 'reflect-metadata';
import {
  ArgumentsHost,
  BadRequestException,
  Catch,
  Controller,
  ExceptionFilter,
  Get,
  HttpException,
  INestApplication,
  Logger,
  LoggerService,
  Module,
} from '@nestjs/common';
import { APP_FILTER, NestFactory } from '@nestjs/core';
import { ExpressAdapter } from '@nestjs/platform-express';
import type { Response } from 'express';
import { createServer, IncomingMessage, Server, ServerResponse } from 'http';
import { AddressInfo } from 'net';
import request from 'supertest';
import { NestLensModule } from '../../nestlens.module';
import { CollectorService } from '../../core/collector.service';
import { STORAGE, StorageInterface } from '../../core/storage/storage.interface';
import { ExceptionEntry, LogEntry } from '../../types';

const SENTINEL = 'alerting probe: sentinel';

/** An error carrying a database driver's code, as Prisma's do. */
const databaseError = (code: string, message: string): Error =>
  Object.assign(new Error(message), { name: 'PrismaClientKnownRequestError', code });

/**
 * The application's own catch-all: an HttpException with its status, a
 * missing record with a 404, anything else with a 500 — logged at `error`,
 * as a catch-all does.
 */
@Catch()
class AllExceptionsFilter implements ExceptionFilter {
  private readonly logger = new Logger(AllExceptionsFilter.name);

  catch(exception: unknown, host: ArgumentsHost): void {
    const response = host.switchToHttp().getResponse<Response>();
    const status =
      exception instanceof HttpException
        ? exception.getStatus()
        : (exception as { code?: unknown }).code === 'P2025'
          ? 404
          : 500;
    if (status >= 500) this.logger.error((exception as Error).message, (exception as Error).stack);
    response.status(status).json({ statusCode: status });
  }
}

/** An application's logger, printing nothing: what NestLens records through it is what counts. */
const silentLogger = (): LoggerService => ({
  log: () => undefined,
  error: () => undefined,
  warn: () => undefined,
  debug: () => undefined,
  verbose: () => undefined,
  fatal: () => undefined,
});

/**
 * The same answers, a moment after the filter is handed the exception, as a
 * filter that reports remotely first does. Provided as `APP_FILTER`, Nest
 * tries NestLens's filter first, which hands the exception on to this one.
 */
@Catch()
class LaterFilter implements ExceptionFilter {
  catch(exception: unknown, host: ArgumentsHost): void {
    setTimeout(() => new AllExceptionsFilter().catch(exception, host), 50);
  }
}

@Controller('probe')
class ProbeController {
  @Get('server-failure')
  serverFailure(): never {
    throw new Error('alerting probe: a route failed');
  }

  @Get('database-failure')
  databaseFailure(): never {
    throw databaseError('P1001', 'connection lost');
  }

  @Get('bad-request')
  badRequest(): never {
    throw new BadRequestException();
  }

  @Get('record-missing')
  recordMissing(): never {
    throw databaseError('P2025', 'no such row');
  }

  /** Succeeds, having logged that something it depends on failed. */
  @Get('logged-failure')
  loggedFailure(): { ok: true } {
    new Logger('ProbeController').error('alerting probe: the cache is unreachable');
    return { ok: true };
  }
}

type FilterOrder =
  | "the application's filter ahead of NestLens's"
  | "NestLens's filter alone"
  | "the application's filter behind NestLens's, answering later";

type Logging = 'no logger' | "the application's logger";

describe.each(
  (
    [
      "the application's filter ahead of NestLens's",
      "NestLens's filter alone",
      "the application's filter behind NestLens's, answering later",
    ] as const
  ).flatMap((order) =>
    (['no logger', "the application's logger"] as const).map(
      (logging) => [order, logging] as [FilterOrder, Logging],
    ),
  ),
)('a failures webhook, with %s and %s', (order: FilterOrder, logging: Logging) => {
  vi.setConfig({ testTimeout: 30_000, hookTimeout: 30_000 });

  let stub: Server;
  let posts: string[];
  let app: INestApplication | undefined;

  // A stand-in per test, so a page an earlier test's application sent late
  // cannot be counted against this one.
  beforeEach(async () => {
    posts = [];
    stub = createServer((incoming: IncomingMessage, response: ServerResponse) => {
      const chunks: Buffer[] = [];
      incoming.on('data', (chunk: Buffer) => chunks.push(chunk));
      incoming.on('end', () => {
        const body = JSON.parse(Buffer.concat(chunks).toString('utf8')) as { text?: string };
        posts.push(body.text ?? '');
        response.writeHead(200);
        response.end('{"ok":true}');
      });
    });
    await new Promise<void>((resolve) => stub.listen(0, '127.0.0.1', resolve));
  });

  afterEach(async () => {
    await app?.close();
    app = undefined;
    stub.closeAllConnections();
    await new Promise<void>((resolve) => stub.close(() => resolve()));
  });

  const start = async (): Promise<INestApplication> => {
    @Module({
      imports: [
        NestLensModule.forRoot({
          alerting: {
            enabled: true,
            webhooks: [
              {
                url: `http://127.0.0.1:${(stub.address() as AddressInfo).port}/hook`,
                type: 'slack',
                events: 'failures',
                throttleMs: 5 * 60 * 1000,
              },
            ],
          },
        }),
      ],
      controllers: [ProbeController],
      providers:
        order === "the application's filter behind NestLens's, answering later"
          ? [{ provide: APP_FILTER, useClass: LaterFilter }]
          : [],
    })
    class ProbeModule {}

    const created = await NestFactory.create(ProbeModule, new ExpressAdapter(), {
      logger: logging === 'no logger' ? false : silentLogger(),
    });
    if (order === "the application's filter ahead of NestLens's") {
      created.useGlobalFilters(new AllExceptionsFilter());
    }
    await created.listen(0, '127.0.0.1');
    return created;
  };

  /**
   * Every page the stand-in received for a request to `path`, once its
   * request entry is stored and a sentinel sent after it has arrived: an
   * alert the request caused is dispatched before the sentinel's.
   */
  const pagesFor = async (path: string, status: number): Promise<string[]> => {
    app = await start();
    await request(app.getHttpServer()).get(path).expect(status);

    const collector = app.get(CollectorService);
    const storage = app.get<StorageInterface>(STORAGE);
    await vi.waitFor(
      async () => {
        await collector.flush();
        const requests = await storage.find({ type: 'request', limit: 100 });
        expect(requests.some((entry) => (entry.payload as { path?: string }).path === path)).toBe(
          true,
        );
      },
      { timeout: 10_000, interval: 20 },
    );

    await collector.collectImmediate('exception', { name: 'Error', message: SENTINEL });
    await vi.waitFor(() => expect(posts.some((text) => text.includes(SENTINEL))).toBe(true), {
      timeout: 5_000,
      interval: 20,
    });
    await new Promise((resolve) => setTimeout(resolve, 200));
    return posts.filter((text) => !text.includes(SENTINEL));
  };

  // The one page says what failed, whichever entry of the request opened it:
  // the exception, or the line Nest's ExceptionsHandler (or the application's
  // filter) logged with the error's message.
  it('pages once for a route that fails unexpectedly, with its message', async () => {
    const pages = await pagesFor('/probe/server-failure', 500);

    expect(pages).toHaveLength(1);
    expect(pages[0]).toContain('alerting probe: a route failed');
  });

  it('pages once for a database error answered with a 500, with its message', async () => {
    const pages = await pagesFor('/probe/database-failure', 500);

    expect(pages).toHaveLength(1);
    expect(pages[0]).toContain('connection lost');
  });

  it('never pages for a bad request', async () => {
    expect(await pagesFor('/probe/bad-request', 400)).toEqual([]);
  });

  if (logging === "the application's logger") {
    it('pages once for an error logged by a request that succeeded, with the line', async () => {
      const pages = await pagesFor('/probe/logged-failure', 200);

      expect(pages).toHaveLength(1);
      expect(pages[0]).toContain('alerting probe: the cache is unreachable');
    });

    // What the page is made from when that line arrives first: Nest's own
    // ExceptionsHandler line, or the application filter's, as recorded.
    it("records the error line a 5xx is logged with, under the request's id", async () => {
      await pagesFor('/probe/server-failure', 500);

      const storage = app!.get<StorageInterface>(STORAGE);
      const exceptions = (await storage.find({ type: 'exception', limit: 10 })) as ExceptionEntry[];
      const routed = exceptions.find((entry) => entry.payload.request !== undefined);
      const lines = (await storage.find({ type: 'log', limit: 100 })) as LogEntry[];
      const line = lines.find((entry) => entry.payload.level === 'error');
      expect(routed?.requestId).toBeDefined();
      expect(line?.requestId).toBe(routed?.requestId);
      // Nest 11's ExceptionsHandler logs the stack as the message, first line
      // `Error: <message>`; a filter of the application's logs what it chose.
      expect(line?.payload.context).toBe(
        order === "NestLens's filter alone" ? 'ExceptionsHandler' : 'AllExceptionsFilter',
      );
      expect(line?.payload.message.split('\n')[0]).toContain('alerting probe: a route failed');
    });
  }

  it('records on each exception the status its request was answered with', async () => {
    app = await start();
    const answers: [string, number][] = [
      ['/probe/bad-request', 400],
      ['/probe/server-failure', 500],
      ...(order === "NestLens's filter alone"
        ? []
        : ([['/probe/record-missing', 404]] as [string, number][])),
    ];
    for (const [path, status] of answers) {
      await request(app.getHttpServer()).get(path).expect(status);
    }

    const storage = app.get<StorageInterface>(STORAGE);
    await vi.waitFor(
      async () => {
        await app!.get(CollectorService).flush();
        expect(await storage.find({ type: 'exception' })).toHaveLength(answers.length);
      },
      { timeout: 10_000, interval: 20 },
    );
    const exceptions = (await storage.find({ type: 'exception' })) as ExceptionEntry[];
    const statusByUrl = Object.fromEntries(
      exceptions.map((entry) => [entry.payload.request?.url, entry.payload.status]),
    );
    expect(statusByUrl).toEqual(Object.fromEntries(answers));
  });

  if (order !== "NestLens's filter alone") {
    it('never pages for a missing record the application answered with a 404', async () => {
      expect(await pagesFor('/probe/record-missing', 404)).toEqual([]);
    });
  }
});
