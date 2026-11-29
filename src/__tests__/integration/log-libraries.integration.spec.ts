/**
 * nestjs-pino and nest-winston, as their documentation sets them up, with
 * NestLens beside them.
 *
 * Each library's own module, its logger installed with `app.useLogger()`
 * after `bufferLogs`, and nothing else: the lines it writes must be the lines
 * it wrote without NestLens, Nest's own lines are recorded once, and with the
 * hook or transport handed to the library, so are the lines logged on it
 * directly, with the request they belong to.
 *
 * Loaded inside the suites, which skip below NestJS 11 — what both libraries
 * admit — so a NestJS 9 or 10 row never loads them.
 *
 * Following AAA (Arrange-Act-Assert).
 */
import { it, expect, vi, afterEach } from 'vitest';
import { Writable } from 'node:stream';
import {
  Controller,
  DynamicModule,
  Get,
  INestApplication,
  Inject,
  Logger,
  LoggerService,
  Module,
  Type,
} from '@nestjs/common';
import { NestFactory } from '@nestjs/core';
import { ExpressAdapter } from '@nestjs/platform-express';
import { NestLensModule } from '../../nestlens.module';
import { NestLensLogger } from '../../index';
import { CollectorService } from '../../core/collector.service';
import { currentRequestId } from '../../core/request-context';
import { WatcherStatusService } from '../../watchers/watcher-status.service';
import { LogEntry } from '../../types';
import { describeOnNest11 } from '../support/nest-major';

vi.setConfig({ testTimeout: 30_000, hookTimeout: 30_000 });

interface Recorded {
  payload: LogEntry['payload'];
  requestId?: string;
}

const capture = (): { stream: Writable; lines: string[] } => {
  const lines: string[] = [];
  const stream = new Writable({
    write(chunk: Buffer, _encoding, done) {
      lines.push(...String(chunk).split('\n').filter(Boolean));
      done();
    },
  });

  return { stream, lines };
};

const opened: INestApplication[] = [];
let recorded: Recorded[] = [];

afterEach(async () => {
  await Promise.all(opened.splice(0).map((app) => app.close()));
  vi.restoreAllMocks();
});

const record = (): void => {
  recorded = [];
  vi.spyOn(CollectorService.prototype, 'collect').mockImplementation(async (type, payload) => {
    if (type === 'log') {
      recorded.push({ payload: payload as LogEntry['payload'], requestId: currentRequestId() });
    }
  });
};

/** Boots `modules` the way the library's README does: buffered, then its logger installed. */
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

const named = (text: string): Recorded[] =>
  recorded.filter(({ payload }) => payload.message === text);

const logStatus = (app: INestApplication) =>
  app
    .get(WatcherStatusService)
    .statuses()
    .find(({ type }) => type === 'log');

describeOnNest11('nestjs-pino', () => {
  // nestjs-pino keeps one pino-http instance per process, built by the first
  // LoggerModule to need it, so this file boots one application with it.
  it('writes what it writes without NestLens, records Nest’s lines once, and PinoLogger’s with their request', async () => {
    // Arrange
    record();
    const { LoggerModule, Logger: PinoNestLogger, InjectPinoLogger } = await import('nestjs-pino');
    const { stream, lines } = capture();

    @Controller('orders')
    class OrdersController {
      constructor(
        @InjectPinoLogger('Orders') private readonly logger: import('nestjs-pino').PinoLogger,
      ) {}

      @Get()
      ship(): string {
        this.logger.info({ orderId: 7 }, 'Order shipped');
        return 'ok';
      }
    }

    const app = await boot(
      [
        NestLensModule.forRoot({}),
        LoggerModule.forRootAsync({
          inject: [NestLensLogger],
          useFactory: (nestLens: NestLensLogger) => ({
            pinoHttp: [
              {
                level: 'trace',
                timestamp: false,
                base: undefined,
                autoLogging: false,
                hooks: nestLens.pinoHooks(),
              },
              stream,
            ],
          }),
        }),
      ],
      [OrdersController],
      (created) => created.get(PinoNestLogger),
    );
    lines.length = 0;

    // Act
    // Through Nest's Logger, so through the wrapper NestLens installed...
    new Logger('Orders').warn('Card declined', { attempt: 2 });
    // ...and the same call made on nestjs-pino's logger itself, past it.
    app.get(PinoNestLogger).warn('Card declined', { attempt: 2 }, 'Orders');
    await fetch(`${await app.getUrl()}/orders`);

    // Assert
    expect(lines[0]).toBe('{"level":40,"context":"Orders","msg":"Card declined"}');
    expect(lines[1]).toBe(lines[0]);
    // One entry per call: the wrapper recorded the first, and pino's hook,
    // which the wrapper held back for it, recorded only the second.
    expect(named('Card declined')).toHaveLength(2);
    const [shipped] = named('Order shipped');
    expect(shipped.payload).toMatchObject({
      level: 'log',
      context: 'Orders',
      metadata: { orderId: 7 },
    });
    expect(shipped.requestId).toEqual(expect.any(String));
    expect(named('Order shipped')).toHaveLength(1);
    expect(logStatus(app)).toMatchObject({
      state: 'recording',
      reason: expect.stringContaining('application logger'),
    });
  });
});

describeOnNest11('nest-winston', () => {
  const setUp = async (withNestLens: boolean) => {
    const { WinstonModule, WINSTON_MODULE_NEST_PROVIDER, WINSTON_MODULE_PROVIDER } =
      await import('nest-winston');
    const winston = await import('winston');
    const { stream, lines } = capture();

    @Controller('orders')
    class OrdersController {
      constructor(
        @Inject(WINSTON_MODULE_PROVIDER) private readonly logger: import('winston').Logger,
      ) {}

      @Get()
      ship(): string {
        this.logger.info('Order shipped', { orderId: 7 });
        return 'ok';
      }
    }

    const written = () => new winston.transports.Stream({ stream, format: winston.format.json() });
    const winstonModule = withNestLens
      ? WinstonModule.forRootAsync({
          inject: [NestLensLogger],
          useFactory: (nestLens: NestLensLogger) => ({
            level: 'debug',
            transports: [written(), nestLens.winstonTransport()],
          }),
        })
      : WinstonModule.forRoot({ level: 'debug', transports: [written()] });

    const app = await boot(
      withNestLens ? [NestLensModule.forRoot({}), winstonModule] : [winstonModule],
      [OrdersController],
      (created) => created.get(WINSTON_MODULE_NEST_PROVIDER),
    );

    return { app, lines };
  };

  it('writes what it wrote without NestLens, and records each line once', async () => {
    record();
    const without = await setUp(false);
    without.lines.length = 0;
    new Logger('Orders').warn('Card declined');
    const printedWithout = [...without.lines];
    await without.app.close();

    const withLens = await setUp(true);
    withLens.lines.length = 0;
    recorded = [];
    new Logger('Orders').warn('Card declined');
    await fetch(`${await withLens.app.getUrl()}/orders`);

    expect(withLens.lines[0]).toBe(printedWithout[0]);
    expect(printedWithout).toEqual([
      '{"context":"Orders","level":"warn","message":"Card declined"}',
    ]);
    expect(named('Card declined').map(({ payload }) => payload)).toEqual([
      { level: 'warn', message: 'Card declined', context: 'Orders' },
    ]);
    const [shipped] = named('Order shipped');
    expect(shipped.payload).toMatchObject({ level: 'log', metadata: { orderId: 7 } });
    expect(shipped.requestId).toEqual(expect.any(String));
    expect(named('Order shipped')).toHaveLength(1);
  });
});
