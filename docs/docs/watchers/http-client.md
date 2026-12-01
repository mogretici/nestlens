---
sidebar_position: 11
---

# HTTP Client Watcher

The HTTP Client Watcher monitors outgoing HTTP requests made by your NestJS application, tracking external API calls, performance, and failures.

With `watchers.httpClient` on, it records every call the process makes with
the global `fetch`, `http.request` or `https.request` — nothing to hand over.
That is where most SDKs send from: openai-node calls `fetch`, firebase-admin
calls `node:http`, google-auth-library reaches `node:http` through gaxios. An
axios instance or `HttpService` you [hand over](#provide-an-http-client-to-nestlens)
is recorded through its interceptors as well, which is how its bodies are seen
on every Node version.

## What Gets Captured

- HTTP method (GET, POST, etc.)
- Full URL and hostname
- Request headers and body
- Response status code
- Response headers and body
- Request duration
- Error messages
- The request that made the call, so it is listed on that request's page
- Sensitive data masking

What each path sees:

| Made with | Recorded through | Method, URL, status, headers, duration, error | Bodies |
| --- | --- | --- | --- |
| global `fetch`, undici | Node's diagnostics channels | Yes | Node 24 and later |
| `http.request`, `https.request` | Node's diagnostics channels | Yes | No |
| axios handed over under `NESTLENS_HTTP_CLIENT` | its interceptors | Yes | Yes |
| axios not handed over | Node's diagnostics channels (axios sends through `node:http`) | Yes | No |

## Zero-config capture through diagnostics channels

Node publishes what its HTTP clients do on
[diagnostics channels](https://nodejs.org/api/diagnostics_channel.html), and
the watcher subscribes to them when it starts. Nothing is patched — not
`fetch`, not `http.request` — and unsubscribing when the module closes is the
whole of giving it back.

- **`fetch` (undici):** `undici:request:create`, `undici:request:headers`,
  `undici:request:trailers` and `undici:request:error`. Bodies arrive on
  `undici:request:bodyChunkSent` and `undici:request:bodyChunkReceived`, which
  undici 7 added: Node 24 and later. Node 22 ships undici 6, which publishes
  neither, so there a `fetch` call is recorded without its bodies.
- **`node:http` and `node:https`:** `http.client.request.start`,
  `http.client.response.finish` and `http.client.request.error`. They carry no
  body on any Node version.

Both families are marked **Stability: 1 – Experimental** in Node's
documentation, so a Node release may change them. A channel nothing publishes
on is simply silent: where one is missing, that part is absent from the entry
and the rest is recorded. A fault while recording is caught where it happens —
it costs the entry, never the call — and logged once.

A call is written when its response has been read to the end, or when it
fails. A body is kept up to `maxBodySize` bytes as it goes by; one that is
longer is recorded as `{ _truncated: true, _size }`, and nothing past the
limit is held in memory. A body sent compressed (`gzip`, `deflate`, `br`) is
decompressed before it is masked; one that is not text is recorded as
`{ _truncated: true, _size, _reason: 'binary' }`. A JSON or form body is read
into its fields, so `sensitiveRequestParams` and `sensitiveResponseParams`
mask it.

Each hop of a redirect `fetch` follows is its own request, and its own entry.

An entry carries the request id and the [OpenTelemetry](../integrations/opentelemetry.md)
trace of the code that made the call. undici reports the end of a response
from the connection it came over, and a pooled keep-alive connection belongs
to whichever call opened it, so the watcher keeps the caller's context from the
moment the call starts and records the entry inside it.

### One entry per axios call

axios on Node sends through `node:http` — or undici, with its `fetch` adapter
— so the calls of an instance you handed over are seen twice: by its
interceptors and by the channels. The interceptors' entry is the one kept: it
has the bodies, and it is what the tab showed before the channels. The watcher
marks each such call from a `transformRequest` step, which axios runs after
every request interceptor, with its method and final URL; the channels leave
the first call that matches alone, and any hop axios follows from it. A plain
call to the same URL made at the same moment is still recorded.

### What is left out

- NestLens's own calls: [alerting webhooks](../configuration/alerting) are
  delivered in a scope the watcher does not record.
- Calls to a NestLens API — a path with a `__nestlens__` segment — such as the
  [MCP server's](../integrations/mcp.md) when it runs in the same process.
- An OpenTelemetry exporter's own calls, such as the OTLP/HTTP exporter
  sending a batch of spans or metrics. The SDK exports with tracing suppressed
  in the context (`suppressTracing` from `@opentelemetry/core`), and a call
  made there is not recorded. This needs `@opentelemetry/api` and
  `openTelemetry` left on; see
  [OpenTelemetry](../integrations/opentelemetry.md#an-exporters-own-calls).
  Any other telemetry or monitoring agent that sends over `fetch` or
  `node:http` is recorded like any call: list its host in `ignoreHosts`.
- Hosts in `ignoreHosts`, and paths in `ignorePaths`.

### Two applications in one process

The diagnostics channels belong to the process, not to an application. With
two NestLens applications in one process, such as a test suite that boots
several, each one subscribes, and each records every outgoing call the
process makes, the other application's included. A call made while the other application served a request carries
that request's id, which this application's storage has no entry for. The
other application's axios calls are among them, since axios sends through
`node:http` and the claim that keeps them to one entry is made only to the
watcher the instance was handed to. To record the process's calls once, leave
the channels on in one application and set `diagnosticsChannels: false` in the
others, which then record only an axios instance handed to them.

### Turning it off

```typescript
NestLensModule.forRoot({
  watchers: {
    httpClient: {
      enabled: true,
      diagnosticsChannels: false, // record only an axios instance handed over
    },
  },
})
```

With the channels off the watcher is what it was before: it records the axios
instance handed over under `NESTLENS_HTTP_CLIENT`, and reports `waiting` until
there is one.

## Configuration

```typescript
NestLensModule.forRoot({
  watchers: {
    httpClient: {
      enabled: true,
      maxBodySize: 64 * 1024, // 64KB
      captureRequestBody: true,
      captureResponseBody: true,
      ignoreHosts: ['localhost', 'internal-service'],
      sensitiveHeaders: ['x-custom-token'],
      sensitiveRequestParams: ['password', 'ssn'],
      sensitiveResponseParams: ['access_token', 'refresh_token'],
    },
  },
})
```

## Configuration Options

| Option | Type | Default | Description |
|--------|------|---------|-------------|
| `enabled` | boolean | `false` | Enable/disable HTTP client tracking |
| `maxBodySize` | number | `64 * 1024` | Max body size to capture (bytes). `0` records the size only, never the content |
| `captureRequestBody` | boolean | `true` | Capture request body |
| `captureResponseBody` | boolean | `true` | Capture response body |
| `ignoreHosts` | string[] | `[]` | Hosts to ignore; a call is left out when its host contains one |
| `ignorePaths` | string[] | `[]` | Paths to ignore, on any host; a call is left out when its URL's path starts with one, the query string aside, as the request watcher's `ignorePaths`. For an axios instance, both ignore options read the URL axios sends to, its `baseURL` included |
| `sensitiveHeaders` | string[] | `[]` | Headers to mask on outgoing calls, on top of `security.dataMasking.sensitiveHeaders` and its defaults |
| `sensitiveRequestParams` | string[] | `[]` | Request body fields to mask, added to a built-in list (`password`, `password_confirmation`, `current_password`, `new_password`, `credit_card`, `card_number`, `cvv`, `cvc`, `pin`, `ssn`, `social_security`, `secret`) and to `security.dataMasking.sensitiveParams` with its defaults |
| `sensitiveResponseParams` | string[] | `[]` | Response body fields to mask, added to a built-in list (`access_token`, `refresh_token`, `api_key`, `api_secret`, `private_key`, `secret`, `token`) and to `security.dataMasking.sensitiveParams` with its defaults |
| `diagnosticsChannels` | boolean | `true` | Record `fetch`, `http.request` and `https.request` calls through Node's diagnostics channels. `false` records only an axios instance handed over |

### When an option is off

`captureRequestBody` and `captureResponseBody` leave `requestBody` and
`responseBody` out, and the entry lists each under `payload.notCaptured` with
the option, such as
`{ field: 'responseBody', option: 'watchers.httpClient.captureResponseBody' }`.
A call no answer came back to has no response body to leave out, and does not
list one. The dashboard shows *Not captured — captureResponseBody is off for the
HTTP Client watcher* in that tab; a body absent for any other reason reads *Not
recorded*.

## Payload Structure

```typescript
interface HttpClientEntry {
  type: 'http-client';
  payload: {
    method: string;             // HTTP method
    url: string;                // Full URL
    hostname?: string;          // Host name
    path?: string;              // Path + query
    requestHeaders?: Record<string, string>;
    requestBody?: unknown;      // Masked if sensitive
    statusCode?: number;        // Response status
    responseHeaders?: Record<string, string>;
    responseBody?: unknown;     // Masked if sensitive
    duration: number;           // Request duration (ms)
    error?: string;             // Error message
    notCaptured?: { field: string; option: string }[]; // What a capture option kept out
  };
}
```

## Usage Example

### Setup HTTP Module

```typescript
import { HttpModule } from '@nestjs/axios';

@Module({
  imports: [HttpModule],
})
export class AppModule {}
```

### Provide an HTTP client to NestLens

Optional: without it, the instance's calls are still recorded through the
diagnostics channels, without their bodies. Handed over, they are recorded
through its interceptors, bodies included, and once.

Provide an instance via the `NESTLENS_HTTP_CLIENT` token. You can pass **either** a NestJS `HttpService` **or** a raw axios instance — the watcher detects an `HttpService` and unwraps its underlying `axiosRef` automatically, so both forms work.

The simplest option is to pass the `HttpService` directly:

```typescript
import { Module } from '@nestjs/common';
import { HttpService } from '@nestjs/axios';
import { NESTLENS_HTTP_CLIENT } from 'nestlens';

@Module({
  providers: [
    {
      provide: NESTLENS_HTTP_CLIENT,
      useExisting: HttpService, // HttpService is unwrapped to axiosRef automatically
    },
  ],
})
export class AppModule {}
```

You can also pass a raw axios instance (or `httpService.axiosRef`) explicitly if you prefer:

```typescript
import { Module } from '@nestjs/common';
import { HttpService } from '@nestjs/axios';
import { NESTLENS_HTTP_CLIENT } from 'nestlens';

@Module({
  providers: [
    {
      provide: NESTLENS_HTTP_CLIENT,
      useFactory: (httpService: HttpService) => httpService.axiosRef,
      inject: [HttpService],
    },
  ],
})
export class AppModule {}
```

### Making HTTP Requests

```typescript
import { Injectable } from '@nestjs/common';
import { HttpService } from '@nestjs/axios';
import { firstValueFrom } from 'rxjs';

@Injectable()
export class ApiService {
  constructor(private httpService: HttpService) {}

  async fetchUsers() {
    // Automatically tracked
    const response = await firstValueFrom(
      this.httpService.get('https://api.example.com/users')
    );
    return response.data;
  }

  async createUser(data: CreateUserDto) {
    const response = await firstValueFrom(
      this.httpService.post('https://api.example.com/users', data)
    );
    return response.data;
  }

  async updateUser(id: string, data: UpdateUserDto) {
    const response = await firstValueFrom(
      this.httpService.put(`https://api.example.com/users/${id}`, data)
    );
    return response.data;
  }
}
```

## Dashboard View

In the NestLens dashboard, HTTP client entries show:

- Timeline of outgoing requests
- Request/response inspection
- Status code distribution
- Slowest external APIs
- Most called endpoints
- Error rate by host
- Network performance metrics

## Sensitive Data Masking

The watcher automatically masks sensitive data:

### Default Masked Headers
- `authorization`
- `cookie`
- `set-cookie`
- `x-api-key`
- `x-auth-token`

### Default Masked Request Params
- `password`
- `password_confirmation`
- `current_password`
- `new_password`
- `credit_card`
- `card_number`
- `cvv`
- `cvc`
- `pin`
- `ssn`
- `social_security`
- `secret`

### Default Masked Response Params
- `access_token`
- `refresh_token`
- `api_key`
- `api_secret`
- `private_key`
- `secret`
- `token`

### Custom Masking

```typescript
NestLensModule.forRoot({
  watchers: {
    httpClient: {
      sensitiveHeaders: ['x-custom-auth', 'x-api-secret'],
      sensitiveRequestParams: ['social_security', 'bank_account'],
      sensitiveResponseParams: ['session_token', 'jwt'],
    },
  },
})

// Masked values appear as: ***REDACTED***
```

## Filtering Requests

```typescript
NestLensModule.forRoot({
  watchers: {
    httpClient: {
      // Ignore internal services
      ignoreHosts: [
        'localhost',
        '127.0.0.1',
        'internal-api',
        'staging-api',
      ],
      // A health check polled every few seconds, on a host whose other calls
      // are worth keeping. `/health` also covers `/healthz` and `/health/ready`.
      ignorePaths: ['/health'],
    },
  },
})
```

## Performance Monitoring

### Track Slow API Calls

```typescript
@Injectable()
export class PaymentService {
  async processPayment(amount: number) {
    // Track which external API calls are slow
    const response = await firstValueFrom(
      this.httpService.post('https://payment-gateway.com/charge', {
        amount,
        currency: 'USD',
      })
    );
    // Dashboard shows if this API is consistently slow
    return response.data;
  }
}
```

### Retry Logic

```typescript
import { retry } from 'rxjs/operators';

async fetchDataWithRetry() {
  // All retry attempts are tracked
  const response = await firstValueFrom(
    this.httpService.get('https://api.example.com/data').pipe(
      retry(3)
    )
  );
  return response.data;
}
```

## Error Handling

```typescript
@Injectable()
export class ExternalApiService {
  async callExternalApi() {
    try {
      const response = await firstValueFrom(
        this.httpService.get('https://api.example.com/data')
      );
      return response.data;
    } catch (error) {
      // Error is tracked automatically with status code and message
      console.error('External API call failed:', error);
      throw new ServiceUnavailableException('External service unavailable');
    }
  }
}
```

## Request/Response Examples

### GET Request
```typescript
await firstValueFrom(
  this.httpService.get('https://api.example.com/users', {
    params: { page: 1, limit: 10 },
    headers: { 'X-API-Key': 'secret' }, // Masked in dashboard
  })
);
```

### POST Request
```typescript
await firstValueFrom(
  this.httpService.post('https://api.example.com/users', {
    name: 'John Doe',
    email: 'john@example.com',
    password: 'secret123', // Masked in dashboard
  })
);
```

## Related Watchers

- [Request Watcher](./request) - See which requests triggered external API calls
- [Exception Watcher](./exception) - Track HTTP client errors
- [Log Watcher](./log) - See logs related to API calls
