/**
 * A microservice's messages are recorded on every way Nest runs one, and its
 * answers are the ones it gives without NestLens.
 *
 * The request watcher and the exception filter skipped every context that was
 * not HTTP, so a hybrid application's TCP handlers, a standalone microservice
 * and anything they threw were invisible. And where Nest did hand a
 * microservice's exception to NestLens's global filter — a standalone
 * microservice, or a hybrid one connected with `inheritAppConfig: true` — the
 * filter rethrew it, which is not an answer in that context: the caller got
 * "Internal server error" for an `RpcException` the handler meant it to read.
 *
 * Driven over real TCP with a real `ClientProxy`, in the three arrangements,
 * against the same application without NestLens for what the caller receives.
 */
import { afterEach, describe, expect, it, vi } from 'vitest';
import { createServer } from 'node:net';
import {
  CanActivate,
  Controller,
  DynamicModule,
  INestApplicationContext,
  Injectable,
  Module,
  Optional,
  UseGuards,
} from '@nestjs/common';
import { NestFactory } from '@nestjs/core';
import {
  ClientProxy,
  ClientProxyFactory,
  EventPattern,
  MessagePattern,
  Payload,
  RpcException,
  Transport,
} from '@nestjs/microservices';
import { firstValueFrom } from 'rxjs';
import { CollectorService } from '../../core/collector.service';
import { INTERCEPTORS_METADATA_KEY } from '../../core/nest-metadata-keys';
import { STORAGE, StorageInterface } from '../../core/storage/storage.interface';
import { NestLensModule } from '../../nestlens.module';
import { ExceptionEntry, LogEntry, MessageEntry } from '../../types';
import { NestLensLogger } from '../../watchers/log.watcher';
import { WatcherStatusService } from '../../watchers/watcher-status.service';

@Injectable()
class Refuse implements CanActivate {
  canActivate(): boolean {
    throw new RpcException({ code: 'E_GUARD', message: 'refused' });
  }
}

@Controller()
class MathController {
  // Absent in the same application without NestLens, which the answers are
  // compared with.
  constructor(@Optional() private readonly logger?: NestLensLogger) {}

  @MessagePattern('sum')
  sum(@Payload() numbers: number[]): number {
    this.logger?.log(`summing ${numbers.length}`, 'Math');
    return numbers.reduce((total, value) => total + value, 0);
  }

  @EventPattern('user.created')
  created(@Payload() user: { id: number; password: string }): void {
    this.logger?.log(`created ${user.id}`, 'Math');
  }

  @MessagePattern('rpc-fail')
  rpcFail(): never {
    throw new RpcException({ code: 'E_NOPE', message: 'nope' });
  }

  @MessagePattern('plain-fail')
  plainFail(): never {
    throw new Error('the database password is hunter2');
  }

  @UseGuards(Refuse)
  @MessagePattern('guarded')
  guarded(): string {
    return 'unreachable';
  }
}

type Arrangement = 'hybrid' | 'hybrid with inheritAppConfig' | 'standalone';

const freePort = async (): Promise<number> =>
  new Promise((resolve, reject) => {
    const server = createServer();
    server.once('error', reject);
    server.listen(0, '127.0.0.1', () => {
      const { port } = server.address() as { port: number };
      server.close(() => resolve(port));
    });
  });

const rootModule = (imports: DynamicModule[]): new () => unknown => {
  @Module({ imports, controllers: [MathController], providers: [Refuse] })
  class AppModule {}
  return AppModule;
};

interface Booted {
  app: INestApplicationContext;
  client: ClientProxy;
  close(): Promise<void>;
}

const boot = async (arrangement: Arrangement, withNestLens: boolean): Promise<Booted> => {
  const port = await freePort();
  const tcp = { transport: Transport.TCP, options: { host: '127.0.0.1', port } } as const;
  const AppModule = rootModule(
    withNestLens ? [NestLensModule.forRoot({ watchers: { message: true } })] : [],
  );

  let app: INestApplicationContext;
  if (arrangement === 'standalone') {
    const microservice = await NestFactory.createMicroservice(AppModule, {
      ...tcp,
      logger: false,
      abortOnError: false,
    });
    await microservice.listen();
    app = microservice;
  } else {
    const http = await NestFactory.create(AppModule, { logger: false, abortOnError: false });
    http.connectMicroservice(tcp, {
      inheritAppConfig: arrangement === 'hybrid with inheritAppConfig',
    });
    await http.startAllMicroservices();
    await http.listen(0, '127.0.0.1');
    app = http;
  }

  const client = ClientProxyFactory.create(tcp);
  await client.connect();

  return {
    app,
    client,
    close: async () => {
      await client.close();
      await app.close();
    },
  };
};

/** What the caller receives: the answer, or what it was refused with. */
const ask = async (client: ClientProxy, pattern: string, data: unknown): Promise<unknown> => {
  try {
    return { answer: await firstValueFrom(client.send(pattern, data)) };
  } catch (refusal) {
    return { refusal };
  }
};

const entries = async <T>(app: INestApplicationContext, type: string): Promise<T[]> => {
  await app.get(CollectorService).flush();
  return (await app
    .get<StorageInterface>(STORAGE)
    .find({ type: type as never, limit: 100 })) as T[];
};

const arrangements: Arrangement[] = ['hybrid', 'hybrid with inheritAppConfig', 'standalone'];

describe.each(arrangements)('a %s microservice', (arrangement) => {
  vi.setConfig({ testTimeout: 30_000, hookTimeout: 30_000 });

  let booted: Booted[] = [];
  const start = async (withNestLens = true): Promise<Booted> => {
    const app = await boot(arrangement, withNestLens);
    booted.push(app);
    return app;
  };

  afterEach(async () => {
    await Promise.all(booted.map((app) => app.close()));
    booted = [];
  });

  it('records a message, what it answered, and what the handler did while answering it', async () => {
    const { app, client } = await start();

    expect(await ask(client, 'sum', [1, 2, 3])).toEqual({ answer: 6 });

    const [message] = await vi.waitFor(async () => {
      const found = await entries<MessageEntry>(app, 'message');
      expect(found).toHaveLength(1);
      return found;
    });
    expect(message.payload).toMatchObject({
      transport: 'tcp',
      pattern: 'sum',
      kind: 'request',
      handler: 'MathController.sum',
      data: [1, 2, 3],
      response: 6,
      status: 'completed',
      context: { remoteAddress: expect.stringContaining('127.0.0.1') },
    });
    expect(message.payload.duration).toBeGreaterThanOrEqual(0);

    const logs = await entries<LogEntry>(app, 'log');
    const summing = logs.find((log) => log.payload.message === 'summing 3');
    expect(summing?.requestId).toBeDefined();
    expect(summing?.requestId).toBe(message.requestId);
  });

  it('records an event, which answers nothing, with its data masked', async () => {
    const { app, client } = await start();

    await firstValueFrom(client.emit('user.created', { id: 7, password: 'hunter2' }));

    const [event] = await vi.waitFor(async () => {
      const found = await entries<MessageEntry>(app, 'message');
      expect(found).toHaveLength(1);
      return found;
    });
    expect(event.payload).toMatchObject({
      pattern: 'user.created',
      kind: 'event',
      status: 'completed',
      data: { id: 7, password: '***REDACTED***' },
    });
    expect(event.payload.response).toBeUndefined();
  });

  it.each(['rpc-fail', 'plain-fail'])(
    'answers %s as it does without NestLens, and records the failure once',
    async (pattern) => {
      const without = await start(false);
      const expected = await ask(without.client, pattern, {});
      const { app, client } = await start();

      expect(await ask(client, pattern, {})).toEqual(expected);

      const [message] = await vi.waitFor(async () => {
        const found = await entries<MessageEntry>(app, 'message');
        expect(found).toHaveLength(1);
        return found;
      });
      expect(message.payload).toMatchObject({ pattern, status: 'failed' });

      const exceptions = await entries<ExceptionEntry>(app, 'exception');
      expect(exceptions).toHaveLength(1);
      expect(exceptions[0].requestId).toBe(message.requestId);
      expect(exceptions[0].payload).toMatchObject({
        context: 'RPC',
        origin: { type: 'message', pattern, transport: 'tcp' },
      });
    },
  );

  it("answers a guard's refusal as it does without NestLens", async () => {
    const without = await start(false);
    const expected = await ask(without.client, 'guarded', {});
    const { app, client } = await start();

    expect(await ask(client, 'guarded', {})).toEqual(expected);

    // A guard runs before any interceptor, so only a global filter sees what
    // it throws — and Nest gives a hybrid microservice the global filters
    // only with `inheritAppConfig: true`.
    const exceptions = await vi.waitFor(async () => {
      const found = await entries<ExceptionEntry>(app, 'exception');
      if (arrangement !== 'hybrid') expect(found).toHaveLength(1);
      return found;
    });
    expect(exceptions.map((entry) => entry.payload.origin?.pattern)).toEqual(
      arrangement === 'hybrid' ? [] : ['guarded'],
    );
  });

  it('says it is recording, and how many handlers it is bound to', async () => {
    const { app } = await start();

    const status = app
      .get(WatcherStatusService)
      .statuses()
      .find((report) => report.type === 'message');

    expect(status).toMatchObject({ state: 'recording', option: 'watchers.message' });
    expect(status?.reason).toContain('Bound to 5');
  });

  it('takes its interceptor off the handlers when the application closes', async () => {
    const first = await start();
    await first.close();
    booted = booted.filter((app) => app !== first);

    expect(Reflect.getMetadata(INTERCEPTORS_METADATA_KEY, MathController.prototype.sum)).toBe(
      undefined,
    );

    // The next application records each message once, not once per
    // application that came before it.
    const { app, client } = await start();
    await ask(client, 'sum', [4]);
    await vi.waitFor(async () => {
      expect(await entries<MessageEntry>(app, 'message')).toHaveLength(1);
    });
  });
});

describe('the message watcher when it is off', () => {
  it('binds nothing to the handlers', async () => {
    const port = await freePort();
    const app = await NestFactory.createMicroservice(
      rootModule([NestLensModule.forRoot({ watchers: { message: false } })]),
      {
        transport: Transport.TCP,
        options: { host: '127.0.0.1', port },
        logger: false,
        abortOnError: false,
      },
    );

    try {
      expect(Reflect.getMetadata(INTERCEPTORS_METADATA_KEY, MathController.prototype.sum)).toBe(
        undefined,
      );
    } finally {
      await app.close();
    }
  });
});
