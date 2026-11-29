---
sidebar_position: 7
---

# OpenTelemetry

If your application runs OpenTelemetry, every entry NestLens records carries the
trace it was recorded in. From an entry's page you can open that trace in your
tracing backend, and see what else NestLens recorded in the same trace.

There is nothing to wire. When `@opentelemetry/api` is installed, as it is with
`@opentelemetry/sdk-node` and the auto-instrumentations, NestLens reads the
active span as each entry is recorded.

## What an entry carries

| Field | What it holds |
|---|---|
| `payload.traceId` | The trace: 32 lowercase hex characters, as your backend shows it |
| `payload.spanId` | The span that was active when the entry was recorded: the HTTP server span for a request, the span around a query for a query the instrumentation wrapped, and so on |
| `payload.traceSampled` | `false` when the SDK's sampler dropped the trace. Your backend then has no record of it. The id still matches any log line that carries it |

An entry gets none of these when:

- `@opentelemetry/api` is not installed;
- `openTelemetry` is `false`, or `{ enabled: false }`;
- no span is active, such as a log line written at startup;
- the span context is not valid: an all-zero id, which is what a propagator
  returns for a `traceparent` header it could not read.

The fields are NestLens's own. A masking term reaches them only by their exact
name, as it does `statusCode` (see
[Data Masking](../security/data-masking.md)).

## Linking to your tracing backend

Give NestLens the URL where a trace opens, with `{traceId}` in it. Use the
trace URL your backend documents; for Grafana it depends on the data source and
the Grafana version.

```typescript
NestLensModule.forRoot({
  openTelemetry: {
    traceUrl: 'https://grafana.example.com/explore?traceId={traceId}',
  },
});
```

```typescript
// Jaeger, opening at the span the entry was recorded in
traceUrl: 'http://localhost:16686/trace/{traceId}?uiFind={spanId}'

// Honeycomb
traceUrl: 'https://ui.honeycomb.io/my-team/environments/prod/trace?trace_id={traceId}'
```

Each entry's page then shows an **Open trace** link. The link is also in the
response of `GET entries/:id` as `traceUrl`, so an AI agent reading through
[MCP](./mcp.md) gets it too.

`{traceId}` and `{spanId}` are each replaced with the entry's id, URL-encoded.
An id that is not a valid trace or span id is never put into the link. The
template has to be an `http:` or `https:` URL with `{traceId}` in it. Anything
else stops the application at startup. A `javascript:` or `data:` URL there
would run as script for whoever opened the dashboard.

Without `traceUrl`, the page still shows the ids, with a copy button.

## Finding everything in a trace

An entry's page lists the other entries recorded in its trace, of every type:
the request, its queries, its logs, the outgoing calls and the commands it ran.
A request's own page already lists what that request produced. The trace list
also reaches entries from a different request in the same trace, such as a call
your application made to its own API, or a job picked up with the trace
propagated.

Through the API, and so through MCP, pass `traceId` to `GET entries/cursor`.
Leave out `type` to get every type:

```bash
curl 'http://localhost:3000/nestlens/__nestlens__/api/entries/cursor?traceId=4bf92f3577b34da6a3ce929d0e0e4736'
```

The id is 32 hex characters. Capitals are accepted.

## An exporter's own calls

The SDK sends what it exports — spans, metrics, logs — with tracing suppressed
in the context, so its exporter's HTTP calls are not traced themselves. The
[HTTP client watcher](../watchers/http-client.md) reads the same flag and does
not record a call made there, so an OTLP/HTTP exporter does not fill the HTTP
client tab with one entry per export interval. A telemetry agent that does not
go through the SDK's export path is recorded like any call; leave it out with
`ignoreHosts`.

With `openTelemetry: false` NestLens does not ask, and the exporter's calls are
recorded.

## Turning it off

```typescript
NestLensModule.forRoot({
  openTelemetry: false,
});
```

## What it costs

Whether `@opentelemetry/api` is installed is checked once, at startup. Without
it, or with `openTelemetry: false`, recording an entry does no OpenTelemetry
work at all.

With it installed, measured through `CollectorService.collect` on Node 22.23,
using the `AsyncLocalStorage` context manager that `@opentelemetry/sdk-node`
registers, 200,000 entries per round, median of seven rounds:

| | per entry |
|---|---|
| `openTelemetry: false` | 1.14 µs |
| on, no active span | 1.18 µs |
| on, inside an active span | 1.40 µs |

That is about 0.2 µs per entry inside a span. Reading the active span takes
0.12 µs of that, and copying the ids onto the entry the rest. The payload is
copied, so the object a watcher handed over is never changed.

## Versions

`@opentelemetry/api` is an optional peer dependency, `^1.0.0`. NestLens reads it
through `trace.getSpanContext(context.active())` and `isSpanContextValid`, both
part of the API since 1.0. NestLens loads the copy your application resolves,
and the API keeps its context manager in a process-wide registry, so NestLens
sees the spans your SDK creates.
