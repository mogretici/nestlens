/**
 * The OpenTelemetry trace an entry was recorded in, when the application runs
 * one.
 *
 * Read by the collector from the active span as each entry arrives, so every
 * watcher's entries carry it without knowing OpenTelemetry exists. Absent when
 * `@opentelemetry/api` is not installed, when `openTelemetry` is off, outside
 * a span, and for a span context that is not valid — all-zero ids, which is
 * what a propagator hands back for a header it could not read.
 */
// A type rather than an interface: intersected with each payload's literal, an
// interface would take away the index signature `Record<string, unknown>`
// casts rely on.
export type TraceCorrelation = {
  /** 32 lowercase hex characters: the trace in your tracing backend. */
  traceId?: string;
  /** 16 lowercase hex characters: the span that was active, not one of NestLens's own. */
  spanId?: string;
  /**
   * Whether the trace was sampled. `false` means the SDK dropped it, so the
   * tracing backend has no record of it — the ids still join the entry to
   * logs that carry them.
   */
  traceSampled?: boolean;
};
