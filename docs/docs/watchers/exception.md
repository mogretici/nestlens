---
sidebar_position: 4
---

# Exception Watcher

The Exception Watcher captures unhandled exceptions and errors in your NestJS application, providing detailed stack traces and context for debugging.

## What Gets Captured

- Exception name (class name)
- Error message
- Stack trace
- HTTP status code (for HTTP exceptions)
- The status the request was answered with (`status`)
- Exception context: `HTTP`, `RPC` or `WebSocket`, or where a resolver threw (see [Context Types](#context-types))
- Request information (method, URL, body)
- Request correlation ID

:::info Where GraphQL exceptions come from
This watcher is an HTTP exception filter: it records what a controller threw.
A resolver that throws is handled by the GraphQL server, never reaches it, and
is recorded by the **GraphQL watcher** instead — which writes both the
operation and an `exception` entry for what the resolver threw, sharing one
request id. So `stats`, the Exceptions page, `sampling.always: ['exception']`
and an alerting webhook on `events: ['exception']` all work on a GraphQL API,
provided `watchers.graphql` is enabled.

Two things are deliberately *not* recorded as exceptions: a document that does
not parse and a field the schema does not have. Nobody threw — the caller made
the mistake — and since an alerting webhook defaults to `events: ['exception']`,
recording them would let anyone with curl page whoever is on call. They are on
the operation entry with its 400.

`watchers.graphql.recordExceptions: false` turns this off; the errors stay on
the operation entry.
:::

## Configuration

```typescript
NestLensModule.forRoot({
  watchers: {
    exception: {
      enabled: true,
      ignoreExceptions: [
        'NotFoundException',
        'UnauthorizedException',
      ],
    },
  },
})
```

## Configuration Options

| Option | Type | Default | Description |
|--------|------|---------|-------------|
| `enabled` | boolean | `true` | Enable/disable exception tracking |
| `ignoreExceptions` | string[] | `[]` | Exception class names to ignore |

## Payload Structure

```typescript
interface ExceptionEntry {
  type: 'exception';
  payload: {
    name: string;                 // Exception class name
    message: string;              // Error message
    stack?: string;               // Stack trace
    code?: string | number;       // HTTP status or error code
    context?: string;             // 'HTTP', 'RPC', 'WebSocket', or 'GraphQL query GetUser user.posts'
    status?: number;              // The status the request was answered with; for a resolver's error, the status it stands for
    cause?: {                     // What it replaced: the handler's error, mapped
      name: string;               // to this one before the filter, or its own cause
      message: string;
      stack?: string;
    };
    request?: {                   // The request that threw
      method: string;
      url: string;
      body?: unknown;             // By the request watcher's captureBody and maxBodySize
    };
    origin?: {                    // The message or gateway event that threw
      type: 'message' | 'websocket';
      pattern: string;            // The message pattern, or the event name
      transport?: string;         // 'tcp', 'kafka', ...; absent for a gateway
      data?: unknown;
    };
    notCaptured?: { field: string; option: string }[]; // 'request.body' or 'origin.data', when kept out
  };
}
```

## Usage Example

The Exception Watcher automatically captures all unhandled exceptions:

```typescript
@Controller('users')
export class UserController {
  @Get(':id')
  async findOne(@Param('id') id: string) {
    const user = await this.userService.findOne(id);

    if (!user) {
      // This exception will be captured automatically
      throw new NotFoundException(`User ${id} not found`);
    }

    return user;
  }

  @Post()
  async create(@Body() data: CreateUserDto) {
    try {
      return await this.userService.create(data);
    } catch (error) {
      // Custom exceptions are also captured
      throw new BadRequestException('Failed to create user');
    }
  }
}
```

### Custom Exceptions

```typescript
// Custom exception class
export class BusinessRuleException extends HttpException {
  constructor(message: string) {
    super(message, HttpStatus.UNPROCESSABLE_ENTITY);
  }
}

// Will be captured with name: 'BusinessRuleException'
@Post('validate')
async validate(@Body() data: any) {
  if (!this.isValid(data)) {
    throw new BusinessRuleException('Data validation failed');
  }
}
```

### Ignoring Expected Exceptions

Some exceptions are expected and don't need tracking:

```typescript
NestLensModule.forRoot({
  watchers: {
    exception: {
      ignoreExceptions: [
        'NotFoundException',        // 404 errors
        'UnauthorizedException',    // 401 errors
        'ForbiddenException',       // 403 errors
      ],
    },
  },
})
```

## Dashboard View

![Exception Detail View](/img/screenshots/exception_detail.png)

In the NestLens dashboard, exception entries appear in the Exceptions tab showing:

- Timeline of all exceptions
- Exception type badges
- Stack trace viewer
- Request context
- Frequency charts (most common exceptions)
- Error rate trends
- Correlation with requests

### Filters Available

- **Names** (`names`) - Contains, against the exception's class name
- **Methods** (`methods`) - The HTTP method of the request that threw
- **Paths** (`paths`) - The URL of the request that threw
- **Resolved** (`resolved`) - The Exceptions page's **All / Unresolved / Resolved** tabs
- **Search** (`search`) - The message, the stack and the request
- **Time window** (`window`) - The last 5 minutes to 24 hours

Every filter and what it matches: [Filtering](../dashboard/filtering.md#exception-filters).

## Exception Analysis

### 1. Find Most Common Errors

The dashboard shows which exceptions occur most frequently:

```typescript
// If you see "ValidationException" occurring frequently:
// - Check input validation rules
// - Add better client-side validation
// - Improve error messages
```

### 2. Debug with Stack Traces

Each exception includes a full stack trace:

```
Error: User not found
    at UserService.findOne (user.service.ts:45:13)
    at UserController.getUser (user.controller.ts:23:32)
    at ...
```

### 3. Correlate with Requests

Click on an exception to see:
- The HTTP request that caused it
- Query parameters and body
- Related database queries
- User who triggered the error

## Exception Handling Best Practices

### 1. Use Specific Exception Types

```typescript
// GOOD: Specific exception types
if (!user) {
  throw new NotFoundException('User not found');
}

if (!canAccess) {
  throw new ForbiddenException('Insufficient permissions');
}

// BAD: Generic errors
if (!user) {
  throw new Error('Something went wrong');
}
```

### 2. Include Context in Messages

```typescript
// GOOD: Descriptive message
throw new NotFoundException(
  `User with ID ${id} not found in organization ${orgId}`
);

// BAD: Vague message
throw new NotFoundException('Not found');
```

### 3. Handle Expected Errors

```typescript
@Post('upload')
async upload(@UploadedFile() file: Express.Multer.File) {
  try {
    return await this.processFile(file);
  } catch (error) {
    // Log but don't throw for expected errors
    if (error instanceof UnsupportedFileTypeError) {
      throw new BadRequestException(
        `File type ${file.mimetype} not supported`
      );
    }
    // Re-throw unexpected errors to be captured
    throw error;
  }
}
```

## Exception Filters Integration

Nest gives an exception to **one** filter: the most specific that catches it —
a method's, then a controller's, then a global one. Among global filters it
tries the one registered **last** first, and matches `@Catch()` types by
`instanceof`, so `@Catch(Error)` takes every `HttpException` too.

NestLens records an exception in two places, so that your filters decide the
answer and NestLens does not have to win that contest to see it:

- **The request watcher**, before any filter runs, records what a handler, an
  interceptor or a pipe throws. This is what records an exception your own
  filter then handles — a method's, a controller's, or a global one tried
  before NestLens's.
- **NestLens's exception filter**, a global `APP_FILTER`, records what reaches
  it: an exception thrown before a handler runs — by a guard, a middleware, or
  for a route that does not exist — when no filter of yours took it first.

A request gets **one** exception entry: the exception its answer was made
from. An interceptor of yours that maps errors — Nest's documentation turns
them into a `BadGatewayException` with `catchError` — may sit outside the
request watcher, which then sees the handler's error while the filter is handed
the mapped one. The entry is the mapped one, the exception the client was
answered with, and the original is its `cause`, shown under **Caused By**,
with its stack under **Cause Stack Trace** — sanitised by
[`security.stackTraceSanitization`](../security/data-masking.md#stack-traces)
as the exception's own is. An
exception that carries a `cause` of its own records that instead:
`new BadGatewayException('…', { cause: error })`. With no NestLens filter
reached, the entry is what the request watcher saw.

`status` is the status the request was answered with: an exception the request
watcher saw is recorded once the answer is out, whichever filter made it, and
one only NestLens's filter saw once that filter has answered. When no answer
went out — the caller left first, or a filter of yours had not answered within
five seconds — it is the status the exception carries, or 500. A failures
[alerting webhook](../configuration/alerting.md#choosing-what-to-alert-on)
reads it: an exception answered below 500 does not page.

NestLens's filter **never decides the answer**. When Nest hands it an exception,
it records it and passes it to the filter Nest would have chosen had NestLens
not been installed — the next global filter whose `@Catch()` matches — and
answers as Nest does only when there is none. A catch-all of yours provided as
`APP_FILTER` in your root module is registered before NestLens's, so Nest tries
NestLens's first; before 0.21.0 it then answered with Nest's default, a 500,
where your filter answers otherwise.

A filter of yours provided as `APP_FILTER` with `scope: Scope.REQUEST` (or
transient) is made per request, and Nest tries it before every global filter,
NestLens's included. A catch-all of that kind answers every exception a
handler throws, and NestLens records it through the request watcher, once,
with the status your filter answered — measured on Express and Fastify. With
the request watcher off nothing reaches NestLens's filter, and
`GET …/api/watchers` says so. Nest does not apply such a filter outside a
controller — a middleware's exception, an unknown route — and NestLens's
filter answers those as Nest would.

The same holds for a GraphQL resolver's exception and a microservice's: the
filter Nest would have chosen answers — a `GqlExceptionFilter` of yours with the
`GraphQLError` it returns, its message and `extensions.code` — and with none,
the exception goes on as Nest would send it. Before 0.21.0, NestLens's filter
rethrew a GraphQL exception, and your filter's error never reached the client.
Measured on Apollo with Express and on Mercurius with Fastify.

Measured on Express and Fastify, with the request watcher on (the default):

| Your filter, and where it is registered | Who answers | What NestLens records |
| --- | --- | --- |
| None | Nest | Every exception |
| `@Catch()`, with `app.useGlobalFilters()` or as `APP_FILTER` in a module imported after `NestLensModule` | Your filter | Every exception a handler, an interceptor or a pipe throws; not a guard's, a middleware's or an unmatched route's |
| `@Catch()`, as `APP_FILTER` in `AppModule` itself | Your filter | Every exception: NestLens's filter is tried first, records it and hands it on |
| `@Catch(HttpException)` or another type, anywhere | Your filter, for that type | Every exception, except one of that type thrown before a handler runs |
| On a controller or a method, with `@UseFilters()` | Your filter | Every exception that handler throws |

With the request watcher off, the filter is the only way in, and a filter of
yours tried before NestLens's takes what it catches unrecorded:

| Your filter, with `watchers: { request: false }` | What NestLens records |
| --- | --- |
| `@Catch()`, with `app.useGlobalFilters()` or as `APP_FILTER` in a module imported after `NestLensModule` | Nothing |
| `@Catch()`, as `APP_FILTER` in `AppModule` itself | Every exception: NestLens's filter is tried first, and hands it on |
| `@Catch(Error)`, ahead of NestLens's | Only a throw that is not an `Error`, such as `throw 'text'` |
| `@Catch(Object)`, ahead of NestLens's | Only a thrown primitive: every `Error` and every object is an `Object` |
| `@Catch(HttpException)`, ahead of NestLens's | Every exception that is not an `HttpException` |
| `@Catch()`, with `app.useGlobalFilters()` after `app.listen()` | Every exception: the routes already have their filters |

The exception watcher reads the same list, as the routes were built with it.
With a filter of yours ahead of NestLens's it names the filter, and says what is
not recorded: with the request watcher on, it reports `recording` and names
what is thrown before a handler runs; with it off, a `@Catch()`, `@Catch(Error)`
or `@Catch(Object)` filter ahead makes it report `waiting`, and the startup
warning lists it. A filter on a controller or a method is not in that list and
is not reported. See
[Is a watcher recording?](./overview.md#is-a-watcher-recording)

:::note What a guard throws
A guard runs before any interceptor, so what it throws reaches no request
watcher: the request has no request entry, and its exception is recorded only
when NestLens's filter is the one Nest hands it to — no filter of yours ahead of
it takes it. Under a catch-all of yours registered after NestLens's, a guard's
exception is answered by your filter and recorded by neither watcher.
:::

## Error Monitoring Alerts

To be told about exceptions as they happen, send them to a webhook: see
[Alerting](../configuration/alerting.md), which defaults to
`events: ['exception']`.

## Context Types

`context` says where the exception was thrown: `HTTP` for a route, `RPC` for a
microservice handler, `WebSocket` for a gateway. One a GraphQL resolver throws
is recorded by the [GraphQL watcher](./graphql) instead, with `GraphQL`, the
operation's type and name and the field path the error carries:
`GraphQL query GetUser user.posts`.

## Microservices and gateways

With the [message watcher](./message) or the [WebSocket watcher](./websocket)
on, an exception their handlers throw is recorded here, with `origin` naming
the message or event and the same `requestId` as the message's entry. What the
caller receives is what it receives without NestLens.

An HTTP exception's `request.body` is recorded as the request's own entry
records it: left out with `watchers.request.captureBody: false`, listed then
as `{ field: 'request.body', option: 'watchers.request.captureBody' }`, and
bounded by `watchers.request.maxBodySize`. The dashboard's *Request Body* tab
names the option.

The data a handler was handed is recorded under `origin.data` as that
watcher's `captureData` says. With it off, the entry lists
`{ field: 'origin.data', option: 'watchers.message.captureData' }` (or
`watchers.websocket.captureData`) under `payload.notCaptured`, and the
dashboard's *Message Data* or *Event Data* tab names the option.

Where Nest gives a microservice the global filters — a standalone one, or a
hybrid one connected with `app.connectMicroservice(options, { inheritAppConfig:
true })` — this filter also sees what is thrown before a handler runs, such as
a guard's refusal, records it, and answers with Nest's own reply for a
microservice: an `RpcException`'s error, or `Internal server error`. It used to
rethrow those, which a microservice does not read as an answer: an
`RpcException` meant for the caller reached it as `Internal server error` on
NestJS 12, and as the thrown value itself on NestJS 9. An exception reaching
both the handler's watcher and this filter is recorded once.

A gateway gets no global filter at all, so a guard's refusal there is not
recorded. The exception watcher switched off records neither.

## Immediate Collection

Exception entries are collected immediately (not batched) because they're critical for debugging. This ensures exceptions are saved even if the application crashes shortly after. An HTTP exception is written as soon as its answer is out, so that it carries the status that was sent.

## Related Watchers

- [Request Watcher](./request) - See the full request that caused the exception
- [Query Watcher](./query) - See if a database query caused the error
- [Log Watcher](./log) - See logs leading up to the exception
