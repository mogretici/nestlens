/**
 * An entry carries the OpenTelemetry trace it was recorded in.
 *
 * Run against the real `@opentelemetry/api` with the SDK's tracer and the
 * `AsyncLocalStorage` context manager an application registers through
 * `@opentelemetry/sdk-node`, so the ids are the ones the tracing backend
 * receives — not values a stub handed back.
 */
import { afterAll, afterEach, beforeAll, describe, expect, it, vi } from 'vitest';
import {
  INVALID_SPAN_CONTEXT,
  ROOT_CONTEXT,
  TraceFlags,
  context,
  trace,
  type Span,
} from '@opentelemetry/api';
import { AsyncLocalStorageContextManager } from '@opentelemetry/context-async-hooks';
import {
  AlwaysOffSampler,
  BasicTracerProvider,
  InMemorySpanExporter,
  SimpleSpanProcessor,
} from '@opentelemetry/sdk-trace-base';
import { Logger } from '@nestjs/common';
import { CollectorService } from '../../core/collector.service';
import { MemoryStorage } from '../../core/storage/memory.storage';
import { resolveTraceReader } from '../../core/trace-context';
import { NestLensConfig } from '../../nestlens.config';
import { Entry } from '../../types';

const exporter = new InMemorySpanExporter();
const provider = new BasicTracerProvider({ spanProcessors: [new SimpleSpanProcessor(exporter)] });
const tracer = provider.getTracer('nestlens-test');
const unsampled = new BasicTracerProvider({ sampler: new AlwaysOffSampler() }).getTracer('off');

beforeAll(() => {
  context.setGlobalContextManager(new AsyncLocalStorageContextManager().enable());
  trace.setGlobalTracerProvider(provider);
});

afterAll(() => {
  trace.disable();
  context.disable();
});

const collectors: CollectorService[] = [];
const collectorWith = (config: NestLensConfig = {}) => {
  const storage = new MemoryStorage();
  const collector = new CollectorService(storage, config);
  collectors.push(collector);
  return { collector, storage };
};

afterEach(async () => {
  await Promise.all(collectors.splice(0).map((collector) => collector.shutdown()));
  exporter.reset();
  vi.restoreAllMocks();
});

const log = (message: string) => ({ level: 'log' as const, message });

const stored = async (storage: MemoryStorage, collector: CollectorService): Promise<Entry[]> => {
  await collector.flush();
  return storage.find({});
};

/** Runs `work` inside an active span, awaited, and hands back the span. */
const inSpan = async (work: () => Promise<unknown>, using = tracer): Promise<Span> =>
  using.startActiveSpan('operation', async (span) => {
    try {
      await work();
      return span;
    } finally {
      span.end();
    }
  });

describe('trace correlation', () => {
  it("records the active span's trace and span ids on the entry", async () => {
    const { collector, storage } = collectorWith();

    const span = await inSpan(async () => {
      // Across an await, as a watcher records after the work it watched.
      await new Promise((resolve) => setTimeout(resolve, 1));
      await collector.collect('log', log('inside'));
    });

    const [entry] = await stored(storage, collector);
    const { traceId, spanId } = span.spanContext();

    expect(traceId).toMatch(/^[0-9a-f]{32}$/);
    expect(entry?.payload).toMatchObject({ traceId, spanId, traceSampled: true });
    // The span the backend received is the one the entry names.
    expect(exporter.getFinishedSpans().map((finished) => finished.spanContext().traceId)).toEqual([
      traceId,
    ]);
  });

  it('records it on an entry saved at once, as an exception is', async () => {
    const { collector } = collectorWith();

    let saved: Entry | null = null;
    const span = await inSpan(async () => {
      saved = await collector.collectImmediate('exception', { name: 'Error', message: 'boom' });
    });

    expect((saved as Entry | null)?.payload).toMatchObject({
      traceId: span.spanContext().traceId,
      spanId: span.spanContext().spanId,
    });
  });

  it('says when the trace was not sampled, so the backend has no record of it', async () => {
    const { collector, storage } = collectorWith();

    const span = await inSpan(() => collector.collect('log', log('unsampled')), unsampled);

    const [entry] = await stored(storage, collector);
    expect(span.spanContext().traceFlags & TraceFlags.SAMPLED).toBe(0);
    expect(entry?.payload).toMatchObject({
      traceId: span.spanContext().traceId,
      traceSampled: false,
    });
  });

  it('records nothing outside a span', async () => {
    const { collector, storage } = collectorWith();

    await collector.collect('log', log('outside'));

    const [entry] = await stored(storage, collector);
    expect(entry?.payload).toEqual(log('outside'));
  });

  it('records nothing for an invalid span context — all-zero ids', async () => {
    const { collector, storage } = collectorWith();
    const invalid = trace.setSpan(ROOT_CONTEXT, trace.wrapSpanContext(INVALID_SPAN_CONTEXT));

    await context.with(invalid, () => collector.collect('log', log('invalid')));

    const [entry] = await stored(storage, collector);
    expect(entry?.payload).toEqual(log('invalid'));
  });

  it('records nothing with openTelemetry: false, or { enabled: false }', async () => {
    for (const openTelemetry of [false, { enabled: false }] as const) {
      const { collector, storage } = collectorWith({ openTelemetry });

      await inSpan(() => collector.collect('log', log('off')));

      const [entry] = await stored(storage, collector);
      expect(entry?.payload, JSON.stringify(openTelemetry)).toEqual(log('off'));
    }
  });

  it('leaves the payload the watcher handed over unchanged', async () => {
    const { collector } = collectorWith();
    const payload = log('mine');

    await inSpan(() => collector.collect('log', payload));

    expect(payload).toEqual(log('mine'));
  });

  it('is what the filter callback sees, so a filter can keep one trace', async () => {
    let seen: Entry | undefined;
    const { collector } = collectorWith({
      filter: (entry) => {
        seen = entry;
        return true;
      },
    });

    const span = await inSpan(() => collector.collect('log', log('filtered')));

    expect(seen?.payload).toMatchObject({ traceId: span.spanContext().traceId });
  });
});

describe('resolveTraceReader', () => {
  const notInstalled = (): never => {
    const error = new Error("Cannot find module '@opentelemetry/api'") as NodeJS.ErrnoException;
    error.code = 'MODULE_NOT_FOUND';
    throw error;
  };

  it('is undefined when @opentelemetry/api is not installed, so collecting costs nothing', () => {
    expect(resolveTraceReader(undefined, notInstalled)).toBeUndefined();
  });

  it('is undefined when switched off, without loading the API at all', () => {
    const load = vi.fn(notInstalled);

    expect(resolveTraceReader(false, load)).toBeUndefined();
    expect(resolveTraceReader({ enabled: false }, load)).toBeUndefined();
    expect(load).not.toHaveBeenCalled();
  });

  it('loads the API once, however many entries are read', async () => {
    const load = vi.fn(() => require('@opentelemetry/api'));
    const read = resolveTraceReader(undefined, load);

    const span = await inSpan(async () => {
      for (let i = 0; i < 100; i += 1) read?.();
    });

    expect(load).toHaveBeenCalledTimes(1);
    expect(context.with(trace.setSpan(ROOT_CONTEXT, span), () => read?.())).toEqual({
      traceId: span.spanContext().traceId,
      spanId: span.spanContext().spanId,
      traceSampled: true,
    });
  });

  it('says so, and records without trace ids, when the API is installed and fails to load', () => {
    const warn = vi.spyOn(Logger.prototype, 'warn').mockImplementation(() => undefined);
    const broken = (): never => {
      throw new SyntaxError('Unexpected token');
    };

    expect(resolveTraceReader(undefined, broken)).toBeUndefined();
    expect(warn).toHaveBeenCalledWith(expect.stringContaining('Unexpected token'));
  });

  it('is silent when the API is simply not installed', () => {
    const warn = vi.spyOn(Logger.prototype, 'warn').mockImplementation(() => undefined);

    resolveTraceReader(undefined, notInstalled);

    expect(warn).not.toHaveBeenCalled();
  });
});
