---
sidebar_position: 2
---

# Request Watcher

The Request Watcher tracks all HTTP requests and responses in your NestJS application, capturing detailed information about endpoints, performance, and data flow.

## What Gets Captured

- HTTP method (GET, POST, PUT, DELETE, etc.)
- Request URL, path, query parameters, and route params
- Request headers (with sensitive header masking)
- Request body (configurable)
- Response status code and headers
- Response body (configurable)
- Client IP address and user agent
- Controller and handler information
- User information (from request.user)
- Session data (from request.session)
- Custom tags
- Duration (milliseconds)
- Memory usage (bytes)

## Configuration

```typescript
NestLensModule.forRoot({
  watchers: {
    request: {
      enabled: true,
      ignorePaths: ['/health', '/metrics'],
      maxBodySize: 64 * 1024, // 64KB
      captureHeaders: true,
      captureBody: true,
      captureResponse: true,
      captureUser: true,
      captureSession: true,
      captureResponseHeaders: true,
      captureControllerInfo: true,
      tags: async (req) => {
        // Return custom tags for this request
        return ['api', req.method.toLowerCase()];
      },
    },
  },
})
```

## Configuration Options

| Option | Type | Default | Description |
|--------|------|---------|-------------|
| `enabled` | boolean | `true` | Enable/disable request tracking |
| `ignorePaths` | string[] | `[]` | Paths to exclude from tracking: a request is left out when its path starts with one. A plain prefix, so `'/auth/'` covers `/auth/login` and `'/auth/*'` matches nothing |
| `maxBodySize` | number | `64 * 1024` | Maximum body size to capture (bytes) |
| `captureHeaders` | boolean | `true` | Capture request headers. The Host (`hostname`), the client's address (`ip`) and its User-Agent (`userAgent`) are recorded either way, each hidden by a `security.dataMasking.sensitiveHeaders` term for its header — `host`, `x-forwarded-for`, `user-agent`: see [Client address and user agent](#client-address-and-user-agent) |
| `captureBody` | boolean | `true` | Capture request body |
| `captureResponse` | boolean | `true` | Capture response body |
| `captureUser` | boolean | `true` | Capture authenticated user info |
| `captureSession` | boolean | `true` | Capture session data |
| `captureResponseHeaders` | boolean | `true` | Capture response headers |
| `captureControllerInfo` | boolean | `true` | Capture controller/handler names |
| `captureMemory` | boolean | `false` | Record heap growth across the handler |
| `tags` | function | `undefined` | Function to generate custom tags |

:::note `captureMemory` is off by default
`process.memoryUsage()` walks V8's heap statistics, and two of those per request
came to about 2.5% of the process's CPU under load — for a figure that is one
global counter read either side of a handler sharing the heap with every other
request in flight. Measured on an endpoint returning `{ok:true}` it ranged from
-570 KB to +671 KB and came out negative once in thirty.

It is still worth having where a single request is being investigated in
isolation, which is why the option exists. See
[Performance](/docs/advanced/performance#request-watcher-memory).
:::

### When an option is off

`captureHeaders`, `captureBody`, `captureResponse`, `captureResponseHeaders`,
`captureUser` and `captureSession` each leave their field out of the entry —
`headers`, `body`, `responseBody`, `responseHeaders`, `user` and `session` — and
the entry lists it under `payload.notCaptured` with the option, such as
`{ field: 'body', option: 'watchers.request.captureBody' }`. A failed request's
`responseBody` is its error, recorded whatever `captureResponse` says, so it is
not listed there.

The dashboard shows *Not captured — captureBody is off for the Request watcher*
in the field's tab, and request replay starts that field empty and says why. A
field absent for any other reason — a GET has no body, and an entry recorded by
an earlier version lists nothing — reads *Not recorded*. `captureMemory` and
`captureControllerInfo` record measurements rather than content and are not
listed.

The Host a request was sent to is recorded as `hostname` whatever
`captureHeaders` says: the hostname filter and request replay read it. It
is masked wherever the `host` header is: a `security.dataMasking`
`sensitiveHeaders` or `sensitiveParams` term covering `host` hides both. A
masked hostname matches no hostname filter, and a replay of it goes to
`localhost`, as one whose Host header was masked always did. The client's
address and user agent are recorded whatever `captureHeaders` says too; see
[Client address and user agent](#client-address-and-user-agent). An
exception the request threw keeps its body out by the same `captureBody`.

## Payload Structure

```typescript
interface RequestEntry {
  type: 'request';
  payload: {
    method: string;               // HTTP method
    url: string;                  // Full URL
    path: string;                 // Path only
    query: Record<string, unknown>;   // Query parameters
    params: Record<string, unknown>;  // Route parameters
    headers?: Record<string, string>; // Absent with captureHeaders: false
    hostname?: string;            // The Host header, port included, recorded whatever captureHeaders says
    body?: unknown;               // Request body
    ip?: string;                  // Client IP, recorded whatever captureHeaders says
    userAgent?: string;           // The User-Agent header, recorded whatever captureHeaders says
    statusCode: number;           // The status the response went out with (see below)
    failed?: true;                // The handler threw anything but an HttpException below 500
    responseBody?: unknown;       // Response body
    responseHeaders?: Record<string, string>;
    duration: number;             // Milliseconds (always present)
    memory?: number;              // Heap growth in bytes, only with captureMemory
    controllerAction?: string;    // e.g., "UserController.create"
    handler?: string;             // Handler method name
    user?: {                      // Authenticated user
      id: string | number;
      name?: string;
      email?: string;
    };
    session?: Record<string, unknown>;
    tags?: string[];              // Custom tags
    replayOf?: number;            // Entry it replays, when sent by request replay
    notCaptured?: { field: string; option: string }[]; // What a capture option kept out
  };
}
```

When a handler throws, `statusCode` is the status the answer went out with,
whichever exception filter made it. The watcher sees the exception before any
filter runs, so it waits for that answer — up to five seconds — and records the
status the exception carries, or 500, when none goes out: the caller left
first, or a filter had not answered in time. A caller that has already left is
not waited for; its request is recorded as soon as the handler fails.

## Usage Example

The Request Watcher automatically intercepts all HTTP requests. No manual instrumentation needed:

```typescript
// Your controller - no changes needed
@Controller('users')
export class UserController {
  @Post()
  async create(@Body() data: CreateUserDto, @Req() request: Request) {
    // Request automatically tracked
    return this.userService.create(data);
  }

  @Get(':id')
  async findOne(@Param('id') id: string) {
    // All endpoints are tracked
    return this.userService.findOne(id);
  }
}
```

### Adding Custom Tags

```typescript
NestLensModule.forRoot({
  watchers: {
    request: {
      tags: async (req) => {
        const tags: string[] = [];

        // Add tags based on path
        if (req.path.startsWith('/api')) {
          tags.push('api');
        }

        // Add tags based on user
        if (req.user) {
          tags.push('authenticated');
          if (req.user.role === 'admin') {
            tags.push('admin');
          }
        }

        // Add tags based on method
        tags.push(req.method.toLowerCase());

        return tags;
      },
    },
  },
})
```

### Ignoring Specific Paths

```typescript
NestLensModule.forRoot({
  watchers: {
    request: {
      ignorePaths: [
        '/health',
        '/metrics',
        '/swagger',
        '/api/internal',
      ],
    },
  },
})
```

## Dashboard View

![Request Detail View](/img/screenshots/request_detail.png)

In the NestLens dashboard, request entries appear in the Requests tab showing:

- Timeline view of all requests
- Method badges (GET, POST, etc.)
- Status code badges (200, 404, 500, etc.)
- Response time charts
- Request/response inspection
- User information
- Correlated queries, logs, and exceptions
- A **Replay** button, when [request replay](../dashboard/request-replay.md) is
  switched on: edit the request and send it through the application again

### Filters Available

- **Methods** (`methods`) - GET, POST, …
- **Status Codes** (`statuses`) - `ERR` for a request that ended with none
- **Paths** (`paths`) - Contains, or a `*` pattern
- **Controllers** (`controllers`) - `UsersController.findAll`
- **Tags** (`tags`) - Any of the tags
- **Duration** (`slower`) - Over 100ms to over 5s
- **Search** (`search`) - The URL, headers, bodies and the rest of the payload

Every filter and what it matches: [Filtering](../dashboard/filtering.md#request-filters).

## Sensitive Data Handling

A request's headers and its response's are masked by
`security.dataMasking.sensitiveHeaders` and its defaults — `authorization`,
`cookie`, `set-cookie`, `x-api-key`, `x-auth-token`, `x-access-token`,
`x-refresh-token`, `x-csrf-token` and `proxy-authorization` — as every entry's
headers are, and by the body and query terms. A masked value is recorded as
`***REDACTED***`, or your `maskReplacement`. See
[Data Masking](../security/data-masking.md#masked-header-patterns).

### Client address and user agent

Every request records the client's address as `ip` and its `User-Agent`
header as `userAgent`, whether or not `captureHeaders` is on. The address is
read by the rule the [IP whitelist](../security/ip-whitelisting.md) uses: the
first entry of `X-Forwarded-For` when `trustProxy` is set (or Express's or
Fastify's own trust-proxy setting, which read the same header), the socket's
address otherwise.

Each is masked wherever the header it is read from is. The precise way to hide
them is a header term, which is matched against header names and these two
fields, never against a body:

```typescript
security: {
  dataMasking: {
    sensitiveHeaders: ['user-agent', 'x-forwarded-for'],
  },
}
```

`user-agent` masks the header and `userAgent`; `x-forwarded-for` masks the
header and `ip` on every request, including one whose address came from the
socket. Any term covering the name `x-forwarded-for` does the same —
`forwarded` and `for` both do, by the
[usual rule](../security/data-masking.md#how-a-field-name-is-matched). No
other header is read for the address, so a term for `x-real-ip` hides that
header and leaves `ip`. A masked `ip` matches no `ips` filter, and the IP
column shows the mask.

A body and query term reaches them as well — by the header's name, as it
reaches the header, or by the field's own: `sensitiveParams: ['userAgent']` or
`['ip']`. That term is matched against every field of every entry, though, and
[a term under four letters](../security/data-masking.md#how-a-field-name-is-matched)
also masks names that start or end with it: `['ip']` masks `zip`, `ipAddress`,
`ship` and `membership` in a body as well, and the `x-real-ip` header.

## Request Correlation

Each request is assigned a unique ID that propagates to all related entries:

```typescript
// Access the request ID in your code
@Get()
async getData(@Req() req: NestLensRequest) {
  const requestId = req.nestlensRequestId;
  // Use for correlation with external systems
}
```

The request ID is also added to response headers as `x-nestlens-request-id`.

## Related Watchers

- [Exception Watcher](./exception) - See exceptions that occurred during requests
- [Query Watcher](./query) - See database queries executed during requests
- [Log Watcher](./log) - See logs emitted during requests
- [HTTP Client Watcher](./http-client) - See outgoing HTTP calls made during requests
