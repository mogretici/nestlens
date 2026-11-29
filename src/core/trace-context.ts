import { InternalLogger } from './internal-logger';
import { OpenTelemetryConfig } from '../nestlens.config';
import { TraceCorrelation } from '../types';

/**
 * The part of `@opentelemetry/api` this reads, as it has been since 1.0.0.
 *
 * `trace.getActiveSpan()` arrived later than `getSpanContext(context.active())`
 * and does the same thing, so the older pair keeps the peer range at `^1.0.0`.
 */
interface OpenTelemetryApi {
  context: { active(): unknown };
  trace: { getSpanContext(context: unknown): SpanContextLike | undefined };
  isSpanContextValid(spanContext: SpanContextLike): boolean;
  TraceFlags: { SAMPLED: number };
}

interface SpanContextLike {
  traceId: string;
  spanId: string;
  traceFlags: number;
}

/** The trace of whatever span is active where it is called, if there is one. */
export type ActiveTraceReader = () => TraceCorrelation | undefined;

const logger = new InternalLogger('NestLens');

const loadApi = (): OpenTelemetryApi => require('@opentelemetry/api') as OpenTelemetryApi;

const isMissing = (error: unknown): boolean =>
  (error as NodeJS.ErrnoException | undefined)?.code === 'MODULE_NOT_FOUND' &&
  String((error as Error).message).includes('@opentelemetry/api');

const enabledBy = (config: boolean | OpenTelemetryConfig | undefined): boolean =>
  typeof config === 'boolean' ? config : config?.enabled !== false;

/**
 * Reads the active span's ids for each entry, or nothing at all.
 *
 * Decided once, when the collector is built. Without `@opentelemetry/api`
 * installed, or with `openTelemetry` off, the answer is `undefined` and the
 * collector never calls into OpenTelemetry — no `require` per entry, no
 * lookup, no branch beyond the one that sees there is no reader.
 *
 * An API that is installed and does not load is a broken install of the
 * application's own tracing, not NestLens's to fail the boot over: it is said
 * once and entries are recorded without trace ids.
 */
export const resolveTraceReader = (
  config: boolean | OpenTelemetryConfig | undefined,
  load: () => unknown = loadApi,
): ActiveTraceReader | undefined => {
  if (!enabledBy(config)) return undefined;

  let api: OpenTelemetryApi;
  try {
    api = load() as OpenTelemetryApi;
  } catch (error) {
    if (!isMissing(error)) {
      logger.warn(
        `@opentelemetry/api is installed but could not be loaded, so entries carry no trace ` +
          `ids: ${error instanceof Error ? error.message : String(error)}`,
      );
    }
    return undefined;
  }

  const sampled = api.TraceFlags.SAMPLED;

  return () => {
    const spanContext = api.trace.getSpanContext(api.context.active());
    // All-zero ids are what a propagator hands back for a header it could not
    // read; an entry linked to that trace would open nothing.
    if (!spanContext || !api.isSpanContextValid(spanContext)) return undefined;

    return {
      traceId: spanContext.traceId,
      spanId: spanContext.spanId,
      traceSampled: (spanContext.traceFlags & sampled) === sampled,
    };
  };
};

/**
 * The key the OpenTelemetry SDK sets in the context while it exports.
 *
 * `suppressTracing()` in `@opentelemetry/core` sets it around every export, so
 * the exporter's own HTTP calls are not traced. `createContextKey` is
 * `Symbol.for(description)` so that every copy of the API agrees on it.
 */
const SUPPRESS_TRACING = 'OpenTelemetry SDK Context Key SUPPRESS_TRACING';

interface ContextApi {
  context: { active(): { getValue(key: symbol): unknown } };
  createContextKey(description: string): symbol;
}

/** Whether the code running where it is called is OpenTelemetry's own export. */
export type TracingSuppressedReader = () => boolean;

/**
 * Tells whether tracing is suppressed in the active context, or `undefined`
 * when there is no `@opentelemetry/api` to ask, or `openTelemetry` is off.
 *
 * Decided once, like `resolveTraceReader`; a broken install was already said
 * by that one, so it is not said again here.
 */
export const resolveTracingSuppressed = (
  config: boolean | OpenTelemetryConfig | undefined,
  load: () => unknown = loadApi,
): TracingSuppressedReader | undefined => {
  if (!enabledBy(config)) return undefined;

  let api: ContextApi;
  try {
    api = load() as ContextApi;
  } catch {
    return undefined;
  }
  if (typeof api.createContextKey !== 'function') return undefined;

  const key = api.createContextKey(SUPPRESS_TRACING);
  return () => api.context.active().getValue(key) === true;
};

const TRACE_ID = /^[0-9a-f]{32}$/;
const SPAN_ID = /^[0-9a-f]{16}$/;

/** The `traceUrl` template configured, if correlation is on. */
export const traceUrlTemplate = (
  config: boolean | OpenTelemetryConfig | undefined,
): string | undefined =>
  typeof config === 'object' && enabledBy(config) ? config.traceUrl : undefined;

/**
 * Refuses a `traceUrl` the dashboard must not render as a link.
 *
 * The template becomes an `href` on every entry's page, so a `javascript:` or
 * `data:` URL there is script run by whoever opens the dashboard. Checked at
 * startup, where a mistake is one line in a log that stops the boot, rather
 * than at render time, where it is a link that silently goes nowhere.
 */
export const assertTraceUrl = (template: string | undefined): void => {
  if (template === undefined) return;

  const fail = (why: string): never => {
    throw new Error(
      `openTelemetry.traceUrl ${why}. It is where an entry's trace opens, written as an ` +
        "http(s) URL with {traceId} in it, such as 'https://grafana.example.com/explore?traceId={traceId}'.",
    );
  };

  if (typeof template !== 'string' || !template.includes('{traceId}')) {
    fail('has no {traceId} placeholder');
  }

  let url: URL;
  try {
    url = new URL(template.replaceAll('{traceId}', '0').replaceAll('{spanId}', '0'));
  } catch {
    return fail(`is not a URL: ${JSON.stringify(template)}`);
  }

  if (url.protocol !== 'http:' && url.protocol !== 'https:') {
    fail(`must be http: or https:, not ${url.protocol}`);
  }
};

/**
 * The link to an entry's trace, or nothing if the entry has no valid one.
 *
 * The ids are checked again here rather than trusted: they come back from a
 * storage another process may write to, and each is URL-encoded into the
 * template whatever it holds.
 */
export const traceLinkFor = (
  template: string | undefined,
  trace: TraceCorrelation | undefined,
): string | undefined => {
  if (!template || !trace?.traceId || !TRACE_ID.test(trace.traceId)) return undefined;

  const spanId = trace.spanId && SPAN_ID.test(trace.spanId) ? trace.spanId : '';

  return template
    .replaceAll('{traceId}', encodeURIComponent(trace.traceId))
    .replaceAll('{spanId}', encodeURIComponent(spanId));
};
