/**
 * A gateway's messages are recorded on both of Nest's WebSocket adapters, and
 * the client hears exactly what it hears without NestLens.
 *
 * Nest gives a gateway the global interceptors but never the global filters,
 * and the request watcher skipped every context that was not HTTP — so a
 * `@SubscribeMessage` handler, and anything it threw, left no trace.
 *
 * Driven through a real Socket.IO client and a real `ws` client against the
 * application's own HTTP server.
 */
import { afterEach, describe, expect, it, vi } from 'vitest';
import { INestApplication, Module, Optional } from '@nestjs/common';
import { NestFactory } from '@nestjs/core';
import { WsAdapter } from '@nestjs/platform-ws';
import {
  MessageBody,
  SubscribeMessage,
  WebSocketGateway,
  WsException,
  WsResponse,
} from '@nestjs/websockets';
import { io, Socket } from 'socket.io-client';
import WebSocket from 'ws';
import { CollectorService } from '../../core/collector.service';
import { INTERCEPTORS_METADATA_KEY } from '../../core/nest-metadata-keys';
import { STORAGE, StorageInterface } from '../../core/storage/storage.interface';
import { NestLensModule } from '../../nestlens.module';
import { ExceptionEntry, LogEntry, WebSocketEntry } from '../../types';
import { NestLensLogger } from '../../watchers/log.watcher';
import { WatcherStatusService } from '../../watchers/watcher-status.service';
import { nestMajor } from '../support/nest-major';

@WebSocketGateway()
class ChatGateway {
  constructor(@Optional() private readonly logger?: NestLensLogger) {}

  @SubscribeMessage('echo')
  echo(@MessageBody() body: { text: string; token?: string }): { text: string } {
    this.logger?.log(`echoing ${body.text}`, 'Chat');
    return { text: body.text };
  }

  @SubscribeMessage('shout')
  shout(@MessageBody() body: { text: string }): WsResponse<string> {
    return { event: 'shouted', data: body.text.toUpperCase() };
  }

  @SubscribeMessage('explode')
  explode(): never {
    throw new WsException('the room is closed');
  }

  @SubscribeMessage('crash')
  crash(): never {
    throw new Error('the database password is hunter2');
  }
}

type Adapter = 'socket.io' | 'ws';

const boot = async (adapter: Adapter, withNestLens: boolean): Promise<INestApplication> => {
  @Module({
    imports: withNestLens ? [NestLensModule.forRoot({ watchers: { websocket: true } })] : [],
    providers: [ChatGateway],
  })
  class AppModule {}

  const app = await NestFactory.create(AppModule, { logger: false, abortOnError: false });
  if (adapter === 'ws') app.useWebSocketAdapter(new WsAdapter(app));
  await app.listen(0, '127.0.0.1');

  return app;
};

/** One client, which sends an event and collects what comes back. */
interface Client {
  /**
   * Sends and resolves with what was received, ack included, once `expected`
   * messages have arrived. With none expected there is nothing to wait on, so
   * it waits a moment for one that should not come.
   */
  send(event: string, data: unknown, expected: number): Promise<unknown[]>;
  close(): void;
}

const received = async (messages: unknown[], expected: number): Promise<void> => {
  if (expected === 0) {
    await new Promise((resolve) => setTimeout(resolve, 300));
    return;
  }
  await vi.waitFor(() => expect(messages.length).toBeGreaterThanOrEqual(expected), {
    timeout: 10_000,
  });
};

const connect = async (app: INestApplication, adapter: Adapter): Promise<Client> => {
  const url = await app.getUrl();

  if (adapter === 'socket.io') {
    const socket: Socket = io(url, { transports: ['websocket'], forceNew: true });
    await new Promise<void>((resolve, reject) => {
      socket.once('connect', () => resolve());
      socket.once('connect_error', reject);
    });

    return {
      send: async (event, data, expected) => {
        const messages: unknown[] = [];
        const listener = (name: string, payload: unknown): void => {
          messages.push({ event: name, data: payload });
        };
        socket.onAny(listener);
        socket.emit(event, data, (ack: unknown) => messages.push({ ack }));
        await received(messages, expected);
        socket.offAny(listener);
        return messages;
      },
      close: () => socket.close(),
    };
  }

  const socket = new WebSocket(url.replace(/^http/, 'ws'));
  await new Promise<void>((resolve, reject) => {
    socket.once('open', () => resolve());
    socket.once('error', reject);
  });

  return {
    send: async (event, data, expected) => {
      const messages: unknown[] = [];
      const listener = (raw: WebSocket.RawData): void => {
        messages.push(JSON.parse(raw.toString()));
      };
      socket.on('message', listener);
      socket.send(JSON.stringify({ event, data }));
      await received(messages, expected);
      socket.off('message', listener);
      return messages;
    },
    close: () => socket.close(),
  };
};

const entries = async <T>(app: INestApplication, type: string): Promise<T[]> => {
  await app.get(CollectorService).flush();
  return (await app
    .get<StorageInterface>(STORAGE)
    .find({ type: type as never, limit: 100 })) as T[];
};

describe.each(['socket.io', 'ws'] as Adapter[])('a gateway on the %s adapter', (adapter) => {
  vi.setConfig({ testTimeout: 30_000, hookTimeout: 30_000 });

  let open: { app: INestApplication; client: Client }[] = [];
  const start = async (withNestLens = true): Promise<{ app: INestApplication; client: Client }> => {
    const app = await boot(adapter, withNestLens);
    const client = await connect(app, adapter);
    open.push({ app, client });
    return { app, client };
  };

  afterEach(async () => {
    for (const { client } of open) client.close();
    await Promise.all(open.map(({ app }) => app.close()));
    open = [];
  });

  it.each([
    ['echo', { text: 'hi', token: 'secret-token' }],
    ['shout', { text: 'hi' }],
  ])('answers %s as it does without NestLens, and records it', async (event, data) => {
    const without = await start(false);
    // The ack on Socket.IO, the answer on `ws`: one message either way.
    const expected = await without.client.send(event, data, 1);
    const { app, client } = await start();

    expect(await client.send(event, data, 1)).toEqual(expected);

    const [message] = await vi.waitFor(async () => {
      const found = await entries<WebSocketEntry>(app, 'websocket');
      expect(found).toHaveLength(1);
      return found;
    });
    expect(message.payload).toMatchObject({
      event,
      gateway: 'ChatGateway',
      handler: `ChatGateway.${event}`,
      adapter,
      status: 'completed',
    });
    expect(message.payload.data).toEqual(
      event === 'echo' ? { text: 'hi', token: '***REDACTED***' } : data,
    );
    expect(message.payload.response).toEqual(
      event === 'echo' ? { text: 'hi' } : { event: 'shouted', data: 'HI' },
    );
    if (adapter === 'socket.io') {
      expect(message.payload).toMatchObject({ namespace: '/' });
      expect(message.payload.clientId).toEqual(expect.any(String));
      expect(message.payload.ip).toContain('127.0.0.1');
    }
  });

  it('attributes what the handler did to the message', async () => {
    const { app, client } = await start();

    await client.send('echo', { text: 'correlated' }, 1);

    const [message] = await vi.waitFor(async () => {
      const found = await entries<WebSocketEntry>(app, 'websocket');
      expect(found).toHaveLength(1);
      return found;
    });
    const logs = await entries<LogEntry>(app, 'log');
    const echoing = logs.find((log) => log.payload.message === 'echoing correlated');

    expect(echoing?.requestId).toBeDefined();
    expect(echoing?.requestId).toBe(message.requestId);
  });

  it.each(['explode', 'crash'])(
    'answers %s as it does without NestLens, and records the exception',
    async (event) => {
      // Socket.IO always hears an answer. Nest's filter before 12 answered a
      // native `ws` client through the EventEmitter's local `emit`, so it heard
      // nothing — with NestLens or without it, which is what is compared.
      const heard = adapter === 'socket.io' || nestMajor >= 12 ? 1 : 0;
      const without = await start(false);
      const expected = await without.client.send(event, { text: 'x' }, heard);
      const { app, client } = await start();

      expect(await client.send(event, { text: 'x' }, heard)).toEqual(expected);
      expect(expected).toHaveLength(heard);

      const [message] = await vi.waitFor(async () => {
        const found = await entries<WebSocketEntry>(app, 'websocket');
        expect(found).toHaveLength(1);
        return found;
      });
      expect(message.payload).toMatchObject({ event, status: 'failed' });

      const exceptions = await entries<ExceptionEntry>(app, 'exception');
      expect(exceptions).toHaveLength(1);
      expect(exceptions[0].requestId).toBe(message.requestId);
      expect(exceptions[0].payload).toMatchObject({
        context: 'WebSocket',
        origin: { type: 'websocket', pattern: event },
      });
    },
  );

  it('says it is recording, and takes its interceptor off when the application closes', async () => {
    const { app } = await start();

    const status = app
      .get(WatcherStatusService)
      .statuses()
      .find((report) => report.type === 'websocket');
    expect(status).toMatchObject({ state: 'recording', option: 'watchers.websocket' });
    expect(status?.reason).toContain('Bound to 4');

    for (const { client } of open) client.close();
    await app.close();
    open = [];

    expect(Reflect.getMetadata(INTERCEPTORS_METADATA_KEY, ChatGateway.prototype.echo)).toBe(
      undefined,
    );
  });
});
