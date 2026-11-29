/**
 * An outgoing call carries the trace of the code that made it.
 *
 * undici publishes the end of a response from the socket's own async context,
 * and a pooled keep-alive socket belongs to whichever call opened it. Read
 * there, every later call on that socket took the first caller's trace: seven
 * sequential fetches under seven spans were recorded under two of them. Run
 * against the real `@opentelemetry/api`, the SDK's tracer and the
 * `AsyncLocalStorage` context manager, over one real keep-alive connection.
 */
import { afterAll, afterEach, beforeAll, describe, expect, it } from 'vitest';
import { createServer, request as httpRequest, Agent, type Server } from 'node:http';
import type { AddressInfo } from 'node:net';
import { context } from '@opentelemetry/api';
import { AsyncLocalStorageContextManager } from '@opentelemetry/context-async-hooks';
import {
  BasicTracerProvider,
  SimpleSpanProcessor,
  type ReadableSpan,
  type SpanExporter,
} from '@opentelemetry/sdk-trace-base';
import { CollectorService } from '../../core/collector.service';
import { MemoryStorage } from '../../core/storage/memory.storage';
import { runInRequestContext } from '../../core/request-context';
import { HttpClientWatcher } from '../../watchers/http-client.watcher';
import { HttpClientEntry } from '../../types';

const tracer = new BasicTracerProvider().getTracer('nestlens-test');

let server: Server;
let base: string;
let sockets = 0;

beforeAll(async () => {
  context.setGlobalContextManager(new AsyncLocalStorageContextManager().enable());
  server = createServer((_req, res) => {
    res.setHeader('content-type', 'text/plain');
    res.end('ok');
  });
  server.on('connection', () => sockets++);
  await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve));
  base = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
});

afterAll(async () => {
  context.disable();
  server.closeAllConnections();
  await new Promise<void>((resolve) => server.close(() => resolve()));
});

const started: { watcher: HttpClientWatcher; collector: CollectorService }[] = [];

const watch = (openTelemetry = true): { storage: MemoryStorage; collector: CollectorService } => {
  const storage = new MemoryStorage();
  const config = { openTelemetry, watchers: { httpClient: { enabled: true } } };
  const collector = new CollectorService(storage, config);
  const watcher = new HttpClientWatcher(collector, config);
  watcher.onModuleInit();
  started.push({ watcher, collector });
  return { storage, collector };
};

afterEach(async () => {
  for (const { watcher, collector } of started.splice(0)) {
    watcher.onModuleDestroy();
    await collector.shutdown();
  }
});

/** Each call's path with the trace and request it was recorded under. */
const recorded = async (
  storage: MemoryStorage,
  collector: CollectorService,
  count: number,
): Promise<Map<string, { spanId?: string; requestId?: string }>> => {
  let entries: HttpClientEntry[] = [];
  for (let attempt = 0; attempt < 100 && entries.length < count; attempt++) {
    await collector.flush();
    entries = (await storage.find({ type: 'http-client' })) as HttpClientEntry[];
    if (entries.length < count) await new Promise((resolve) => setTimeout(resolve, 10));
  }
  expect(entries).toHaveLength(count);
  return new Map(
    entries.map((entry) => [
      entry.payload.path ?? '',
      { spanId: entry.payload.spanId, requestId: entry.requestId },
    ]),
  );
};

/** Runs each call in turn, each inside its own span and request. */
const sequentially = async (
  calls: number,
  call: (index: number) => Promise<void>,
): Promise<Map<string, { spanId?: string; requestId?: string }>> => {
  const expected = new Map<string, { spanId?: string; requestId?: string }>();
  for (let index = 0; index < calls; index++) {
    await tracer.startActiveSpan(`call-${index}`, async (span) => {
      await runInRequestContext(`request-${index}`, () => call(index));
      expected.set(`/call?n=${index}`, {
        spanId: span.spanContext().spanId,
        requestId: `request-${index}`,
      });
      span.end();
    });
  }
  return expected;
};

describe('the trace and request of an outgoing call over a reused connection', () => {
  it('are the caller’s for the global fetch (undici), not the connection opener’s', async () => {
    const { storage, collector } = watch();
    const before = sockets;

    const expected = await sequentially(4, async (index) => {
      await (await fetch(`${base}/call?n=${index}`)).text();
    });

    // Fewer connections than calls: some call rode a connection another opened.
    expect(sockets - before).toBeLessThan(4);
    expect(await recorded(storage, collector, 4)).toEqual(expected);
  });

  it('are the caller’s for node:http with a keep-alive agent', async () => {
    const { storage, collector } = watch();
    const agent = new Agent({ keepAlive: true, maxSockets: 1 });
    const before = sockets;

    const expected = await sequentially(3, (index) => {
      return new Promise<void>((resolve, reject) => {
        const req = httpRequest(`${base}/call?n=${index}`, { agent }, (res) =>
          res.resume().on('end', resolve),
        );
        req.on('error', reject);
        req.end();
      });
    });

    agent.destroy();
    expect(sockets - before).toBe(1);
    expect(await recorded(storage, collector, 3)).toEqual(expected);
  });
});

describe("an OpenTelemetry exporter's own calls", () => {
  /**
   * What the OTLP/HTTP exporter does: send each batch over HTTP. The SDK runs
   * every export with tracing suppressed in the context, so the exporter's
   * calls are not traced themselves; NestLens leaves them out the same way.
   */
  const httpExporter = (): SpanExporter & { sent: Promise<void> } => {
    let markSent: () => void = () => undefined;
    const sent = new Promise<void>((resolve) => (markSent = resolve));
    return {
      sent,
      export(_spans: ReadableSpan[], done) {
        void fetch(`${base}/v1/traces`, { method: 'POST', body: '{}' })
          .then((response) => response.text())
          .then(() => {
            done({ code: 0 });
            markSent();
          });
      },
      shutdown: async () => undefined,
    };
  };

  /** Paths recorded around one export: a call in a span, the export, a call after. */
  const aroundAnExport = async (openTelemetry: boolean, count: number): Promise<string[]> => {
    const { storage, collector } = watch(openTelemetry);
    const exporter = httpExporter();
    const exporting = new BasicTracerProvider({
      spanProcessors: [new SimpleSpanProcessor(exporter)],
    }).getTracer('exporting');

    await exporting.startActiveSpan('work', async (span) => {
      await (await fetch(`${base}/call?n=app`)).text();
      span.end();
    });
    await exporter.sent;
    await (await fetch(`${base}/call?n=after`)).text();

    return [...(await recorded(storage, collector, count)).keys()].sort();
  };

  it('are not recorded, while the application’s calls around them are', async () => {
    expect(await aroundAnExport(true, 2)).toEqual(['/call?n=after', '/call?n=app']);
  });

  it('are recorded with openTelemetry off, which asks OpenTelemetry nothing', async () => {
    expect(await aroundAnExport(false, 3)).toEqual(['/call?n=after', '/call?n=app', '/v1/traces']);
  });
});
