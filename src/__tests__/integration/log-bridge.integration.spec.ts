/**
 * An application keeps the logger it installed, and its Logs tab fills.
 *
 * A production application enabled `watchers.log` and installed a logger of
 * its own; NestLens recorded only through `NestLensLogger`, which would have
 * replaced it, so its Logs tab stayed empty. NestLens now wraps the
 * application logger it finds when the application initialises, and `wrap()`
 * does the same by hand from the first line. These boot real applications and
 * count what the application's logger received and what NestLens recorded.
 *
 * Following AAA (Arrange-Act-Assert).
 */
import { describe, it, expect, vi, afterEach } from 'vitest';
import {
  Controller,
  Get,
  INestApplication,
  Logger,
  LoggerService,
  Module,
  NestApplicationOptions,
} from '@nestjs/common';
import { NestFactory } from '@nestjs/core';
import { Test } from '@nestjs/testing';
import { ExpressAdapter } from '@nestjs/platform-express';
import { NestLensModule } from '../../nestlens.module';
import { NestLensConfig } from '../../nestlens.config';
import { NestLensLogger } from '../../index';
import { CollectorService } from '../../core/collector.service';
import { currentRequestId } from '../../core/request-context';
import { applicationLogger } from '../../watchers/application-logger';
import { bridgeOf } from '../../watchers/logger-bridge';
import { WatcherStatusService } from '../../watchers/watcher-status.service';
import { LogEntry } from '../../types';

vi.setConfig({ testTimeout: 30_000, hookTimeout: 30_000 });

/** The application's own logger: every call, with its arguments. */
class AppLogger implements LoggerService {
  readonly calls: { method: string; args: unknown[] }[] = [];

  log(...args: unknown[]): void {
    this.calls.push({ method: 'log', args });
  }
  error(...args: unknown[]): void {
    this.calls.push({ method: 'error', args });
  }
  warn(...args: unknown[]): void {
    this.calls.push({ method: 'warn', args });
  }
  debug(...args: unknown[]): void {
    this.calls.push({ method: 'debug', args });
  }
  verbose(...args: unknown[]): void {
    this.calls.push({ method: 'verbose', args });
  }

  received(message: string): unknown[][] {
    return this.calls.filter(({ args }) => args[0] === message).map(({ args }) => args);
  }
}

interface Recorded {
  payload: LogEntry['payload'];
  requestId?: string;
}

@Controller('orders')
class OrdersController {
  private readonly logger = new Logger('Orders');

  @Get()
  place(): string {
    this.logger.log('Order placed', { orderId: 7 });
    return 'ok';
  }
}

/** Reads the protected static, as `HostLogger` in dashboard-server.ts does. */
class StaticLogger extends Logger {
  static current(): LoggerService | undefined {
    return StaticLogger.staticInstanceRef;
  }
}

/** Nest's own console logger, taken before any application here installs one. */
const NEST_DEFAULT = StaticLogger.current();

const installedLogger = (): LoggerService | undefined => {
  const current = applicationLogger();
  return current.kind === 'installed' ? current.logger : undefined;
};

const opened: INestApplication[] = [];

afterEach(async () => {
  await Promise.all(opened.splice(0).map((app) => app.close()));
  Logger.overrideLogger(NEST_DEFAULT ?? false);
  vi.restoreAllMocks();
});

const boot = async (
  options: NestApplicationOptions,
  before?: (app: INestApplication) => void,
  config: NestLensConfig = {},
): Promise<{ app: INestApplication; recorded: Recorded[] }> => {
  const recorded: Recorded[] = [];
  vi.spyOn(CollectorService.prototype, 'collect').mockImplementation(async (type, payload) => {
    if (type === 'log') {
      recorded.push({ payload: payload as LogEntry['payload'], requestId: currentRequestId() });
    }
  });

  @Module({ imports: [NestLensModule.forRoot(config)], controllers: [OrdersController] })
  class AppModule {}

  const app = await NestFactory.create(AppModule, new ExpressAdapter(), {
    abortOnError: false,
    ...options,
  });
  opened.push(app);
  before?.(app);
  // `listen()`, as a main.ts does: NestJS 9 flushes `bufferLogs` only once it
  // is listening, and `init()` alone never does.
  await app.listen(0, '127.0.0.1');

  return { app, recorded };
};

const messages = (recorded: Recorded[], text: string): Recorded[] =>
  recorded.filter(({ payload }) => payload.message === text);

const logStatus = (app: INestApplication) => {
  const found = app
    .get(WatcherStatusService)
    .statuses()
    .find(({ type }) => type === 'log');
  if (!found) throw new Error('no log status');
  return found;
};

describe("the application's own logger", () => {
  it('still receives every line unchanged, and each is recorded once', async () => {
    // Arrange
    const appLogger = new AppLogger();
    const { recorded } = await boot({ logger: appLogger });

    // Act
    new Logger('Billing').warn('Card declined', { attempt: 2 });
    Logger.error('Ledger closed', 'Error: closed\n    at close', 'Ledger');

    // Assert
    expect(appLogger.received('Card declined')).toEqual([
      ['Card declined', { attempt: 2 }, 'Billing'],
    ]);
    expect(appLogger.received('Ledger closed')).toEqual([
      ['Ledger closed', 'Error: closed\n    at close', 'Ledger'],
    ]);
    expect(messages(recorded, 'Card declined').map(({ payload }) => payload)).toEqual([
      { level: 'warn', message: 'Card declined', context: 'Billing', metadata: { attempt: 2 } },
    ]);
    expect(messages(recorded, 'Ledger closed')).toHaveLength(1);
  });

  it('is installed with bufferLogs, and prints and records each buffered line once', async () => {
    // The order nestjs-pino documents: buffer, create, useLogger, listen.
    // Nest flushes the buffer for an HTTP application when `init()` ends, or
    // on NestJS 9 once it listens — after the wrapper is installed either way.
    const appLogger = new AppLogger();
    const { recorded } = await boot({ bufferLogs: true }, (app) => app.useLogger(appLogger));

    new Logger('Orders').log('After init');

    const initialised = appLogger.calls
      .map(({ args }) => String(args[0]))
      .filter((line) => line.includes('dependencies initialized'));
    expect(initialised.length).toBeGreaterThan(0);
    expect(new Set(initialised).size).toBe(initialised.length);
    expect(
      recorded
        .map(({ payload }) => payload.message)
        .filter((line) => line.includes('dependencies initialized')),
    ).toEqual(initialised);
    expect(appLogger.received('After init')).toHaveLength(1);
    expect(messages(recorded, 'After init')).toHaveLength(1);
  });

  it('records nothing printed before it was wrapped, without bufferLogs', async () => {
    // Module initialisation and route mapping run before `onModuleInit`.
    const appLogger = new AppLogger();
    const { recorded } = await boot({ logger: appLogger });

    expect(
      appLogger.calls.some(({ args }) => String(args[0]).includes('dependencies initialized')),
    ).toBe(true);
    expect(
      recorded.some(({ payload }) => payload.message.includes('dependencies initialized')),
    ).toBe(false);
  });

  it('records the buffered startup lines too when wrap() installs it', async () => {
    const appLogger = new AppLogger();
    const { recorded } = await boot({ bufferLogs: true }, (app) =>
      app.useLogger(app.get(NestLensLogger).wrap(appLogger)),
    );

    const startup = recorded.filter(({ payload }) =>
      payload.message.includes('dependencies initialized'),
    );
    expect(startup.length).toBeGreaterThan(0);
    expect(startup.length).toBe(
      appLogger.calls.filter(({ args }) => String(args[0]).includes('dependencies initialized'))
        .length,
    );
  });

  it('belongs to the request it was logged in', async () => {
    const appLogger = new AppLogger();
    const { app, recorded } = await boot({ logger: appLogger }, undefined, {
      watchers: { request: true },
    });

    await fetch(`${await app.getUrl()}/orders`);

    const [placed] = messages(recorded, 'Order placed');
    expect(placed.payload).toMatchObject({ context: 'Orders', metadata: { orderId: 7 } });
    expect(placed.requestId).toEqual(expect.any(String));
  });

  it('reports the log watcher recording, through that logger', async () => {
    const { app } = await boot({ logger: new AppLogger() });

    expect(logStatus(app)).toMatchObject({
      state: 'recording',
      reason: expect.stringContaining('AppLogger'),
      docs: expect.stringContaining('/docs/watchers/log#keep-your-own-logger'),
    });
  });

  it('is handed back when the application closes', async () => {
    const appLogger = new AppLogger();
    const { app } = await boot({ logger: appLogger });
    expect(installedLogger()).not.toBe(appLogger);

    await app.close();

    expect(installedLogger()).toBe(appLogger);
  });

  it("prints NestLens's own lines and does not record them, by the call and not the name", async () => {
    const appLogger = new AppLogger();
    const { recorded } = await boot({ logger: appLogger });

    // The application's own service, named like one of NestLens's.
    new Logger('PruningService').log('Pruned the archive');

    const own = appLogger.calls.filter(({ args }) => args[args.length - 1] === 'PruningService');
    expect(own.map(({ args }) => args[0])).toContain('Pruned the archive');
    expect(own.length).toBeGreaterThan(1);
    expect(
      recorded
        .filter(({ payload }) => payload.context === 'PruningService')
        .map(({ payload }) => payload.message),
    ).toEqual(['Pruned the archive']);
  });

  it("does not record NestLens's own lines that bufferLogs held back either", async () => {
    // Held during startup and printed later, outside the call that logged
    // them — through the wrapper, which is installed by then.
    const appLogger = new AppLogger();
    const { recorded } = await boot({ bufferLogs: true }, (app) => app.useLogger(appLogger));

    const nestLensLines = appLogger.calls
      .map(({ args }) => String(args[0]))
      .filter((line) => line.startsWith('Pruning service started'));
    expect(nestLensLines).toHaveLength(1);
    expect(recorded.filter(({ payload }) => payload.context === 'PruningService')).toEqual([]);
    // The application's own buffered lines are still recorded.
    expect(recorded.some(({ payload }) => payload.context === 'InstanceLoader')).toBe(true);
  });

  it('is not wrapped while the log watcher is off', async () => {
    const appLogger = new AppLogger();
    const { recorded } = await boot({ logger: appLogger }, undefined, { watchers: { log: false } });

    new Logger('Orders').log('Not recorded');

    expect(installedLogger()).toBe(appLogger);
    expect(appLogger.received('Not recorded')).toHaveLength(1);
    expect(recorded).toEqual([]);
  });

  it('says what to do when it is replaced after NestLens wrapped the one before it', async () => {
    const { app } = await boot({ logger: new AppLogger() });

    app.useLogger(new AppLogger());

    expect(logStatus(app)).toMatchObject({
      state: 'waiting',
      reason: expect.stringContaining('app.useLogger(app.get(NestLensLogger).wrap(yourLogger))'),
    });
  });
});

describe('a standalone application context', () => {
  // `createApplicationContext` initialises before it returns, so a logger
  // installed on what it returns arrives after NestLens looked.
  const create = async () => {
    // A worker has no HTTP layer for the exception filter, and on NestJS 9
    // that filter cannot initialise in an application context at all.
    @Module({ imports: [NestLensModule.forRoot({ watchers: { exception: false } })] })
    class WorkerModule {}

    const context = await NestFactory.createApplicationContext(WorkerModule, {
      bufferLogs: true,
      abortOnError: false,
    });
    opened.push(context as unknown as INestApplication);
    return context;
  };

  it('says its logger arrived after initialisation, and how to record it', async () => {
    const context = await create();

    context.useLogger(new AppLogger());

    const status = context
      .get(WatcherStatusService)
      .statuses()
      .find(({ type }) => type === 'log');
    expect(status).toMatchObject({
      state: 'waiting',
      reason: expect.stringContaining('installed after the application initialised'),
    });
    expect(status?.reason).toContain('app.useLogger(app.get(NestLensLogger).wrap(yourLogger))');
  });

  it('records through the logger wrap() installs there', async () => {
    const recorded: unknown[] = [];
    vi.spyOn(CollectorService.prototype, 'collect').mockImplementation(async (type, payload) => {
      if (type === 'log') recorded.push(payload);
    });
    const context = await create();
    const appLogger = new AppLogger();

    context.useLogger(context.get(NestLensLogger).wrap(appLogger));
    new Logger('Worker').log('Job done');

    expect(appLogger.received('Job done')).toHaveLength(1);
    expect(recorded).toContainEqual(expect.objectContaining({ message: 'Job done' }));
    expect(
      context
        .get(WatcherStatusService)
        .statuses()
        .find(({ type }) => type === 'log')?.state,
    ).toBe('recording');
  });
});

describe('NestLensLogger as the application logger', () => {
  it('is not wrapped, and records each line once', async () => {
    const { app, recorded } = await boot({ bufferLogs: true }, (booted) =>
      booted.useLogger(booted.get(NestLensLogger)),
    );
    // Nothing under test needs the line on the terminal.
    (app.get(NestLensLogger) as unknown as { printMessages: () => void }).printMessages = () =>
      undefined;

    new Logger('Orders').log('Once');

    expect(installedLogger()).toBe(app.get(NestLensLogger));
    expect(messages(recorded, 'Once')).toHaveLength(1);
  });
});

describe("@nestjs/testing's logger", () => {
  it('is left alone: it prints only errors, so a wrapper would record lines nobody saw', async () => {
    // Arrange
    const recorded: unknown[] = [];
    vi.spyOn(CollectorService.prototype, 'collect').mockImplementation(async (type, payload) => {
      if (type === 'log') recorded.push(payload);
    });
    const moduleRef = await Test.createTestingModule({
      imports: [NestLensModule.forRoot({})],
    }).compile();
    const app = moduleRef.createNestApplication();
    opened.push(app);
    await app.init();

    // Act
    new Logger('Orders').log('Not printed');

    // Assert
    expect(applicationLogger().kind).toBe('testing');
    expect(bridgeOf(StaticLogger.current())).toBeUndefined();
    expect(recorded).toEqual([]);
    expect(logStatus(app)).toMatchObject({
      state: 'waiting',
      reason: expect.stringContaining('@nestjs/testing'),
    });
  });
});

describe("Nest's own console logger", () => {
  it('is left alone, and the reason names the line that records it', async () => {
    const { app } = await boot({});

    expect(applicationLogger()).toEqual({ kind: 'nest' });
    expect(logStatus(app)).toMatchObject({
      state: 'waiting',
      reason: expect.stringContaining('app.useLogger(app.get(NestLensLogger))'),
      docs: expect.stringContaining('/docs/watchers/log#using-nestlens-logger'),
    });
  });
});
