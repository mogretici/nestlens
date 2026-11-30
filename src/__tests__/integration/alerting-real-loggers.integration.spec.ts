/**
 * What a failures webhook sends when the application logs through pino or
 * winston: nestjs-pino with NestLens's pino hooks, nest-winston with its
 * transport, and a pino instance of the application's own with the hooks
 * behind a logger of its own — each installed as the application logger, as
 * their documentation sets them up.
 *
 * Nest's ExceptionsHandler logs every 5xx it answers at `error`, through the
 * application logger, under the request's id. One failed request pages once,
 * and the page names the failure, whichever of its entries arrives first. Each
 * line is recorded once — the wrapper and the hook or transport both hear a
 * line logged through Nest's `Logger` — and NestLens's own lines, a failed
 * delivery here, are not recorded at all.
 *
 * Loaded inside the suites, which skip below NestJS 11 — what both libraries
 * admit.
 */
import { it, expect, vi, afterEach, beforeEach } from 'vitest';
import { Writable } from 'node:stream';
import {
  Controller,
  DynamicModule,
  Get,
  INestApplication,
  LoggerService,
  Module,
  Type,
} from '@nestjs/common';
import { NestFactory } from '@nestjs/core';
import { ExpressAdapter } from '@nestjs/platform-express';
import { createServer, IncomingMessage, Server, ServerResponse } from 'http';
import { AddressInfo } from 'net';
import { NestLensModule } from '../../nestlens.module';
import { NestLensLogger } from '../../index';
import { NestLensConfig } from '../../nestlens.config';
import { CollectorService } from '../../core/collector.service';
import { STORAGE, StorageInterface } from '../../core/storage/storage.interface';
import { LogEntry } from '../../types';
import { describeOnNest11 } from '../support/nest-major';

vi.setConfig({ testTimeout: 30_000, hookTimeout: 30_000 });

const ROUTE_FAILURE = 'alerting probe: a route failed';
const LOGGED_FAILURE = 'alerting probe: the cache is unreachable';

/** Somewhere for the libraries to print that is not the test's output. */
const silent = (): Writable =>
  new Writable({
    write(_chunk, _encoding, done) {
      done();
    },
  });

let stub: Server;
let refusing: Server;
let posts: string[];
const opened: INestApplication[] = [];

beforeEach(async () => {
  posts = [];
  stub = createServer((incoming: IncomingMessage, response: ServerResponse) => {
    const chunks: Buffer[] = [];
    incoming.on('data', (chunk: Buffer) => chunks.push(chunk));
    incoming.on('end', () => {
      posts.push((JSON.parse(Buffer.concat(chunks).toString('utf8')) as { text: string }).text);
      response.writeHead(200);
      response.end('{"ok":true}');
    });
  });
  // A second destination that refuses every delivery, so NestLens logs a
  // line of its own for each alert.
  refusing = createServer((incoming: IncomingMessage, response: ServerResponse) => {
    incoming.resume();
    incoming.on('end', () => {
      response.writeHead(500);
      response.end();
    });
  });
  await Promise.all(
    [stub, refusing].map(
      (server) => new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve)),
    ),
  );
});

afterEach(async () => {
  await Promise.all(opened.splice(0).map((app) => app.close()));
  for (const server of [stub, refusing]) {
    server.closeAllConnections();
    await new Promise<void>((resolve) => server.close(() => resolve()));
  }
  vi.restoreAllMocks();
});

const alerting = (): NestLensConfig => ({
  alerting: {
    enabled: true,
    webhooks: [stub, refusing].map((server) => ({
      url: `http://127.0.0.1:${(server.address() as AddressInfo).port}/hook`,
      type: 'slack' as const,
      events: 'failures' as const,
      throttleMs: 0,
    })),
  },
});

/** Boots `modules` as the library's README does: buffered, then its logger installed. */
const boot = async (
  modules: (DynamicModule | Type<unknown>)[],
  controllers: Type<unknown>[],
  appLogger: (app: INestApplication) => LoggerService,
): Promise<INestApplication> => {
  @Module({ imports: modules, controllers })
  class AppModule {}

  const app = await NestFactory.create(AppModule, new ExpressAdapter(), {
    bufferLogs: true,
    abortOnError: false,
  });
  opened.push(app);
  app.useLogger(appLogger(app));
  await app.listen(0, '127.0.0.1');
  return app;
};

/** Every page `path` caused, once it has been answered and its entries written. */
const pagesFor = async (app: INestApplication, path: string): Promise<string[]> => {
  posts = [];
  await fetch(`${await app.getUrl()}${path}`);
  await app.get(CollectorService).flush();
  await vi.waitFor(() => expect(posts.length).toBeGreaterThan(0), { timeout: 5_000 });
  // Long enough for a second page, which is what is being ruled out.
  await new Promise((resolve) => setTimeout(resolve, 300));
  await app.get(CollectorService).flush();
  return [...posts];
};

const errorLines = async (app: INestApplication): Promise<LogEntry[]> => {
  await app.get(CollectorService).flush();
  const lines = (await app
    .get<StorageInterface>(STORAGE)
    .find({ type: 'log', limit: 1000 })) as LogEntry[];
  return lines.filter(({ payload }) => payload.level === 'error' || payload.level === 'warn');
};

/** What every logger is measured on, once it is booted. */
const measure = async (app: INestApplication): Promise<void> => {
  const failed = await pagesFor(app, '/probe/server-failure');
  expect(failed).toHaveLength(1);
  expect(failed[0]).toContain(ROUTE_FAILURE);

  const logged = await pagesFor(app, '/probe/logged-failure');
  expect(logged).toHaveLength(1);
  expect(logged[0]).toContain(LOGGED_FAILURE);

  const lines = await errorLines(app);
  // Nest's ExceptionsHandler line and the route's own, each once.
  expect(
    lines.filter(({ payload }) => payload.message.split('\n')[0].includes(ROUTE_FAILURE)),
  ).toHaveLength(1);
  expect(lines.filter(({ payload }) => payload.message.includes(LOGGED_FAILURE))).toHaveLength(1);
  // NestLens's own warnings about the refusing destination, never.
  expect(lines.filter(({ payload }) => payload.message.includes('webhook #'))).toEqual([]);
};

describeOnNest11('nestjs-pino with NestLens’s pino hooks', () => {
  it('pages once per failure, naming it, and records each line once', async () => {
    const { LoggerModule, Logger: PinoNestLogger, InjectPinoLogger } = await import('nestjs-pino');

    @Controller('probe')
    class ProbeController {
      constructor(
        @InjectPinoLogger('Probe') private readonly logger: import('nestjs-pino').PinoLogger,
      ) {}

      @Get('server-failure')
      serverFailure(): never {
        throw new Error(ROUTE_FAILURE);
      }

      @Get('logged-failure')
      loggedFailure(): string {
        this.logger.error(LOGGED_FAILURE);
        return 'ok';
      }
    }

    const app = await boot(
      [
        NestLensModule.forRoot(alerting()),
        LoggerModule.forRootAsync({
          inject: [NestLensLogger],
          useFactory: (nestLens: NestLensLogger) => ({
            pinoHttp: [{ autoLogging: false, hooks: nestLens.pinoHooks() }, silent()],
          }),
        }),
      ],
      [ProbeController],
      (created) => created.get(PinoNestLogger),
    );

    await measure(app);
  });
});

describeOnNest11('nest-winston with NestLens’s transport', () => {
  it('pages once per failure, naming it, and records each line once', async () => {
    const { WinstonModule, WINSTON_MODULE_NEST_PROVIDER, WINSTON_MODULE_PROVIDER } =
      await import('nest-winston');
    const winston = await import('winston');
    const { Inject } = await import('@nestjs/common');

    @Controller('probe')
    class ProbeController {
      constructor(
        @Inject(WINSTON_MODULE_PROVIDER) private readonly logger: import('winston').Logger,
      ) {}

      @Get('server-failure')
      serverFailure(): never {
        throw new Error(ROUTE_FAILURE);
      }

      @Get('logged-failure')
      loggedFailure(): string {
        this.logger.error(LOGGED_FAILURE);
        return 'ok';
      }
    }

    const app = await boot(
      [
        NestLensModule.forRoot(alerting()),
        WinstonModule.forRootAsync({
          inject: [NestLensLogger],
          useFactory: (nestLens: NestLensLogger) => ({
            transports: [
              new winston.transports.Stream({ stream: silent() }),
              nestLens.winstonTransport(),
            ],
          }),
        }),
      ],
      [ProbeController],
      (created) => created.get(WINSTON_MODULE_NEST_PROVIDER),
    );

    await measure(app);
  });
});

describeOnNest11('a pino of the application’s own, with the hooks, behind its own logger', () => {
  it('pages once per failure, naming it, and records each line once', async () => {
    const { default: pino } = await import('pino');
    let logOnPino: ((message: string) => void) | undefined;

    @Controller('probe')
    class ProbeController {
      @Get('server-failure')
      serverFailure(): never {
        throw new Error(ROUTE_FAILURE);
      }

      @Get('logged-failure')
      loggedFailure(): string {
        logOnPino?.(LOGGED_FAILURE);
        return 'ok';
      }
    }

    const app = await boot([NestLensModule.forRoot(alerting())], [ProbeController], (created) => {
      const logger = pino({ hooks: created.get(NestLensLogger).pinoHooks() }, silent());
      logOnPino = (message) => logger.error(message);
      // The application's adapter from Nest's LoggerService to its pino.
      const at =
        (level: 'info' | 'error' | 'warn' | 'debug' | 'trace' | 'fatal') =>
        (message: unknown, ...rest: unknown[]): void => {
          const context = rest.length > 0 ? rest[rest.length - 1] : undefined;
          logger[level]({ context }, String(message));
        };
      return {
        log: at('info'),
        error: at('error'),
        warn: at('warn'),
        debug: at('debug'),
        verbose: at('trace'),
        fatal: at('fatal'),
      };
    });

    await measure(app);
  });
});
