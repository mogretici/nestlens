---
sidebar_position: 20
---

# GraphQL Watcher

The GraphQL Watcher tracks all GraphQL operations (queries, mutations, and subscriptions) in your NestJS application, capturing detailed information about performance, errors, and N+1 query detection.

## What Gets Captured

- Operation type (query, mutation, subscription)
- Operation name and query string
- Variables (with sensitive value masking)
- Response data (optional)
- GraphQL errors — and, for what a resolver threw, an `exception` entry beside
  the operation, so the Exceptions page, `stats`, `sampling.always` and alerting
  work here as they do for HTTP (see `recordExceptions`). It carries the
  `status` the error stands for, read as a subscription's error is (see
  [Subscription Tracking](#subscription-tracking)): a resolver's `UnauthorizedException` is
  401, a `TypeError` 500
- Execution timing (parsing, validation, execution)
- Field-level resolver traces (optional)
- N+1 query detection
- Subscription lifecycle events
- Client IP and user agent
- Authenticated user information
- Batch operation tracking

:::info Persisted queries
Automatic persisted queries are recorded like any other operation. With APQ a
client sends the document once and only its hash afterwards, and Apollo
resolves the text from its cache after the request has started — an adapter
that reads the query when the request begins sees nothing on every call but the
first. NestLens waits for the text and records all of them, and an operation
whose hash the server could not resolve is recorded under that hash, since a
cache that keeps missing is worth seeing.

Mercurius resolves a persisted query before its hooks run, so nothing there is
affected.
:::

## Supported GraphQL Servers

NestLens automatically detects and supports:

- **Apollo Server** (`@apollo/server`)
- **Mercurius** (Fastify GraphQL)

## Configuration

```typescript
NestLensModule.forRoot({
  watchers: {
    graphql: {
      enabled: true,
      server: 'auto', // 'apollo' | 'mercurius' | 'auto'
      captureVariables: true,
      captureResponse: false,
      ignoreIntrospection: true,
      ignoreOperations: ['HealthCheck'],
      detectN1Queries: true,
      n1Threshold: 10,
      traceFieldResolvers: false,
      subscriptions: {
        enabled: true,
        trackMessages: false,
        trackConnectionEvents: true,
      },
      tags: async (ctx) => {
        return [ctx.operationType, ctx.operationName ?? 'anonymous'];
      },
    },
  },
})
```

## Configuration Options

| Option | Type | Default | Description |
|--------|------|---------|-------------|
| `enabled` | boolean | `false` | Enable/disable GraphQL tracking |
| `server` | string | `'auto'` | GraphQL server type: 'apollo', 'mercurius', or 'auto' |
| `maxQuerySize` | number | `8192` | Maximum query size to capture (bytes) |
| `captureVariables` | boolean | `true` | Capture operation variables |
| `maxVariablesSize` | number | `65536` | Maximum size of the recorded variables (bytes) |
| `sensitiveVariables` | string[] \| `{ replace: string[] }` | `['password', 'token', ...]` | Variable names to mask, added to the defaults and to `security.dataMasking.sensitiveParams` |
| `captureHeaders` | boolean | `true` | Record the operation's request headers, masked as every entry's headers are. `ip` and `userAgent` are recorded either way: see [Client address and user agent](#client-address-and-user-agent) |
| `sensitiveHeaders` | string[] | `[]` | Header names to mask on GraphQL operations, added to `security.dataMasking.sensitiveHeaders` and its defaults. `user-agent` masks `userAgent` too, `x-forwarded-for` masks `ip` |
| `ignoreIntrospection` | boolean | `true` | Ignore introspection queries |
| `ignoreOperations` | string[] | `[]` | Operation names to ignore |
| `recordExceptions` | boolean | `true` | Also record what a resolver threw as an `exception` entry |
| `traceFieldResolvers` | boolean | `false` | Enable field-level resolver tracing |
| `traceSlowResolvers` | number | `undefined` | Only trace resolvers slower than this (ms) |
| `resolverTracingSampleRate` | number | `0.1` | Sample rate for resolver tracing (0-1) |
| `detectN1Queries` | boolean | `true` | Enable N+1 query detection |
| `n1Threshold` | number | `10` | Resolver call count to trigger N+1 warning |
| `samplingRate` | number | `1.0` | Overall sampling rate (0-1) |
| `captureResponse` | boolean | `false` | Capture response data |
| `maxResponseSize` | number | `65536` | Maximum response size to capture (bytes) |
| `tags` | function | `undefined` | Function to generate custom tags |

### What raising `maxResponseSize` costs

A captured response is serialized and walked key by key on your application's
event loop, so this option buys detail with latency added to the operation that
returned it:

| Response | Cost per operation |
|---------:|-------------------:|
| 70 KB | ~0.3 ms |
| 280 KB | ~1.2 ms |
| 980 KB | ~3.7 ms |
| 4900 KB | ~27 ms |

The cost is linear in the size of the response. Responses **over** the limit are
cheap — around 0.2 ms whatever their size, because they are rejected without
being serialized — so the table describes the responses you choose to keep, and
raising the limit is what moves a response into it.

64 KB is enough to read a response on the dashboard. Reach for
`ignoreOperations` or a lower `samplingRate` before reaching for a bigger limit.

Run `npm run benchmark:sanitizer` to measure this on your own hardware rather
than trusting figures from someone else's.

### Subscription Options

| Option | Type | Default | Description |
|--------|------|---------|-------------|
| `enabled` | boolean | `true` | Track subscriptions |
| `trackMessages` | boolean | `false` | Track individual subscription messages |
| `captureMessageData` | boolean | `false` | Capture message payload data |
| `maxTrackedMessages` | number | `100` | Maximum messages to track per subscription |
| `trackConnectionEvents` | boolean | `true` | Track connection/disconnection events |

### When an option is off

An option that keeps part of an operation out says so on its entry:
`payload.notCaptured` lists each field it left out with the option that did,
such as `{ field: 'responseData', option: 'watchers.graphql.captureResponse' }`.
`captureVariables` covers `variables`, `captureHeaders` `headers`,
`captureResponse` `responseData` and, on a subscription's messages,
`subscriptions.captureMessageData` `responseData`.

The dashboard shows *Not captured — captureResponse is off for the GraphQL
watcher* in that field's tab, with the option to turn on, instead of an empty
viewer. `captureResponse` is off by default, and the `failures-only` preset
turns it off, so that is what most operations show. A response that was
recorded is shown as it was, `{}` included, and a failed operation's
`data: null` as `null`. A field absent for any other reason — a response
without `data`, or an entry recorded by an earlier version, which lists
nothing — reads *Not recorded*.

A subscription's variables are bounded by `maxVariablesSize` as an operation's
are.

`captureVariables: false` keeps the variables off every entry NestLens makes of
the operation. The request watcher records nothing for the GraphQL endpoint, so
no request body carries them either: Apollo (on Express) and Mercurius (on
Fastify) answer it outside Nest's controllers, and where a Nest `@Resolver`
runs, Nest calls the global interceptors in the `graphql` context, which the
request watcher leaves to this one. What a
resolver does with a value is recorded by the watcher that sees it: a query's
parameters, a log line, a mail.

## Payload Structure

```typescript
interface GraphQLEntry {
  type: 'graphql';
  payload: {
    operationName?: string;           // Operation name (if named)
    operationType: 'query' | 'mutation' | 'subscription';
    query: string;                    // GraphQL query string
    queryHash: string;                // Hash for grouping similar queries
    variables?: Record<string, unknown>;

    // Timing
    duration: number;                 // Total duration (ms)
    parsingDuration?: number;         // Query parsing time (ms)
    validationDuration?: number;      // Query validation time (ms)
    executionDuration?: number;       // Resolver execution time (ms)

    // Response
    statusCode: number;               // HTTP status (200, 400, 500, etc.)
    hasErrors: boolean;               // Whether response contains errors
    errors?: GraphQLErrorInfo[];      // GraphQL errors
    responseData?: unknown;           // Response data (if captured)

    // Performance
    resolverCount?: number;           // Number of resolver calls
    fieldCount?: number;              // Number of fields in selection
    depthReached?: number;            // Maximum query depth

    // N+1 Detection
    potentialN1?: PotentialN1Warning[];

    // Client context
    ip?: string;                      // Recorded whatever captureHeaders says
    userAgent?: string;               // The User-Agent header, likewise
    user?: RequestUser;

    // Batching
    batchIndex?: number;              // Index in batch (0-based)
    batchSize?: number;               // Total batch size
    batchId?: string;                 // Batch identifier

    // Subscriptions
    subscriptionId?: string;
    subscriptionEvent?: 'start' | 'data' | 'error' | 'complete';
    messageCount?: number;
    subscriptionDuration?: number;

    // Field traces (opt-in)
    fieldTraces?: GraphQLFieldTrace[];

    // Left out by configuration
    notCaptured?: { field: string; option: string }[]; // What a capture option kept out
  };
}
```

## Usage Example

GraphQL monitoring is **zero-config**. Once you enable the watcher with `graphql: true`, NestLens auto-detects whether you are running Apollo Server or Mercurius and registers the necessary plugin/hooks for you. No manual plugin wiring is required.

### Apollo Server Integration

Just enable the watcher. NestLens detects `@nestjs/apollo` / `@apollo/server` and automatically registers its Apollo plugin during module setup:

```typescript
@Module({
  imports: [
    NestLensModule.forRoot({
      watchers: {
        graphql: true,
      },
    }),
    GraphQLModule.forRoot({
      driver: ApolloDriver,
      autoSchemaFile: true,
    }),
  ],
})
export class AppModule {}
```

You no longer need to inject `GraphQLWatcher` and add `graphqlWatcher.getPlugin()` manually — the plugin is wired up for you.

### Mercurius Integration

Mercurius is handled automatically as well. NestLens detects `mercurius` / `@nestjs/mercurius` and registers its hooks via `onApplicationBootstrap` after Fastify is ready:

```typescript
@Module({
  imports: [
    NestLensModule.forRoot({
      watchers: {
        graphql: true,
      },
    }),
    GraphQLModule.forRoot({
      driver: MercuriusDriver,
      autoSchemaFile: true,
    }),
  ],
})
export class AppModule {}
```

No manual `fastify.register(mercurius, { hooks: ... })` wiring is required.

### Manual Wiring

Only for a server NestLens cannot reach on its own: an `ApolloServer` built by
hand rather than through `GraphQLModule`, or Mercurius on a Fastify instance the
application's HTTP adapter does not expose. `GraphQLWatcher.getPlugin()` hands
out the plugin for whichever server was detected, and from then on the watcher
reports itself `recording` (see [Is a watcher recording?](./overview.md#is-a-watcher-recording)).

Apollo takes it as a plugin:

```typescript
import { ApolloServer, ApolloServerPlugin } from '@apollo/server';
import { GraphQLWatcher } from 'nestlens';

const graphqlWatcher = app.get(GraphQLWatcher);

const server = new ApolloServer({
  typeDefs,
  resolvers,
  plugins: [graphqlWatcher.getPlugin() as ApolloServerPlugin],
});
```

Mercurius takes it as a set of hooks. Its `addHook` is typed one hook name at
a time, so each is registered under its own name:

```typescript
import { GraphQLWatcher } from 'nestlens';

type Hook = (...args: unknown[]) => Promise<void>;
type HookName =
  | 'preParsing'
  | 'preValidation'
  | 'preExecution'
  | 'onResolution'
  | 'preSubscriptionParsing'
  | 'preSubscriptionExecution'
  | 'onSubscriptionResolution'
  | 'onSubscriptionEnd';

const hooks = app.get(GraphQLWatcher).getPlugin() as Record<HookName, Hook>;

fastify.graphql.addHook('preParsing', hooks.preParsing);
fastify.graphql.addHook('preValidation', hooks.preValidation);
fastify.graphql.addHook('preExecution', hooks.preExecution);
fastify.graphql.addHook('onResolution', hooks.onResolution);
fastify.graphql.addHook('preSubscriptionParsing', hooks.preSubscriptionParsing);
fastify.graphql.addHook('preSubscriptionExecution', hooks.preSubscriptionExecution);
fastify.graphql.addHook('onSubscriptionResolution', hooks.onSubscriptionResolution);
fastify.graphql.addHook('onSubscriptionEnd', hooks.onSubscriptionEnd);
```

Leave it out where NestLens registers the plugin itself: a second registration
is ignored rather than recorded twice, so it adds nothing.

## N+1 Query Detection

The GraphQL Watcher automatically detects potential N+1 query issues by tracking resolver call patterns:

```typescript
// Example: N+1 warning
{
  potentialN1: [{
    field: 'posts',
    parentType: 'User',
    count: 50,
    suggestion: 'Consider using DataLoader for User.posts field'
  }]
}
```

Configure N+1 detection:

```typescript
NestLensModule.forRoot({
  watchers: {
    graphql: {
      detectN1Queries: true,
      n1Threshold: 10, // Warn when a resolver is called 10+ times
    },
  },
})
```

## Field-Level Tracing

Enable detailed resolver timing for performance optimization:

```typescript
NestLensModule.forRoot({
  watchers: {
    graphql: {
      traceFieldResolvers: true,
      resolverTracingSampleRate: 0.1, // 10% sampling
      traceSlowResolvers: 50, // Only trace resolvers > 50ms
    },
  },
})
```

## Subscription Tracking

Subscription tracking needs no wiring. NestLens instruments the built schema
once the application has started, so it sees every subscription whichever
server and whichever WebSocket protocol you use — Apollo with `graphql-ws`,
the older `subscriptions-transport-ws`, or Mercurius.

Four events can be recorded, three of them by default, all sharing one
`subscriptionId`:

| Event | When | Recorded by default |
|---|---|---|
| `start` | the client subscribes | yes |
| `data` | a message is pushed | no — set `trackMessages` |
| `error` | the stream fails | yes |
| `complete` | the subscription ends | yes |

An `error` entry takes its `statusCode` from the error: `extensions.http.status`
where it names one, a Nest `HttpException`'s status, then its `extensions.code`
as Apollo answers it (`BAD_USER_INPUT` 400, `UNAUTHENTICATED` 401, `FORBIDDEN`
403, `NOT_FOUND` 404), and 500 for an error that says nothing. The code is kept
in the recorded error's `extensions`. A refusal mid-stream is then a 4xx, not a
server failure, for `failures-only` and the failures webhook as for the reader.
The `exception` entry for a resolver's error takes its `status` by the same
rule, reading what the resolver threw as well as the error.

Messages are off by default because a busy subscription produces a great many
of them. `captureMessageData` additionally stores the message body, which goes
through the same masking as every other payload.

Track WebSocket subscription lifecycle:

```typescript
NestLensModule.forRoot({
  watchers: {
    graphql: {
      subscriptions: {
        enabled: true,
        trackMessages: true, // Track each message
        captureMessageData: false, // Don't capture message content
        trackConnectionEvents: true,
      },
    },
  },
})
```

## Dashboard View

![GraphQL Detail View](/img/screenshots/graphql_detail.png)

In the NestLens dashboard, GraphQL entries appear in the GraphQL tab showing:

- Timeline view of all operations
- Operation type badges (Query, Mutation, Subscription)
- Error highlighting
- N+1 warnings
- Query hash grouping
- Subscription lifecycle events
- Field-level timing waterfall (when enabled)

### Filters Available

- **Operation Types** (`operationTypes`) - query, mutation, subscription
- **Operation Names** (`operationNames`) - Contains, against the name
- **Errors** (`hasErrors`) - Operations that returned errors
- **N+1** (`hasN1`) - Operations with a suspected N+1
- **Search** (`search`) - The query, variables and everything else recorded

Every filter and what it matches: [Filtering](../dashboard/filtering.md#graphql-filters).

## Sensitive Data Handling

### Client address and user agent

Every operation and subscription entry records the client's address as `ip`
and its `User-Agent` header as `userAgent`, whether or not `captureHeaders` is
on. The address is read as the request watcher reads it: the first entry of
`X-Forwarded-For` when `trustProxy` is set (on Mercurius, Fastify's own
`trustProxy`, which reads the same header), the socket's address otherwise.

Each is masked wherever the header it is read from is: a `user-agent` term
masks `userAgent`, an `x-forwarded-for` term masks `ip`, in
`security.dataMasking.sensitiveHeaders` or in this watcher's own
`sensitiveHeaders`. That is the precise way to hide them. A body and query
term covering `userAgent` or `ip` hides them too, along with every other field
it covers — `['ip']` also masks `zip`, `ipAddress`, `ship` and `membership`;
see [Client address and user agent](./request.md#client-address-and-user-agent).

### Variables

The GraphQL Watcher automatically masks these sensitive variables by default:

- `password`
- `token`, `secret`
- `apiKey`, `api_key`
- `accessToken`, `access_token`
- `refreshToken`, `refresh_token`
- `authorization`
- `apiSecret`, `api_secret`
- `privateKey`, `private_key`
- `creditCard`, `credit_card`
- `ssn`, `pin`

### How a Variable Name Is Matched

By the rule every masking term in NestLens follows, described under
[How a Field Name Is Matched](../security/data-masking.md#how-a-field-name-is-matched):
a name is masked when it contains a term, unless what follows the term only
describes the value — `tokenCount` and `passwordPolicy` stay readable,
`tokenString` and `secretB64` do not. A term shorter than four letters counts
only where it starts or ends a word, so the default `pin` masks `pinCode` and
`userpin` and leaves `shipping`, `spinner` and `topping` readable; `isPinned`,
whose second word starts with it, is masked. `apiToken`,
`api_token` and `API-TOKEN` are one field written three ways, and the plural
is the same field: `tokens` and `apiKeys` are masked by the singular terms.

A term ending in `*` matches any name starting with those letters.

### Which Terms Apply

Three lists are masked for, as one:

1. the defaults above,
2. everything `security.dataMasking.sensitiveParams` masks, including *its*
   defaults — `cvv`, `cvc`, `card_number`, `passwd`, `social_security` and
   anything you added there,
3. whatever `sensitiveVariables` names.

The third *adds* to the first two. That matters here more than elsewhere: the
watcher builds a clean copy of the variables and the response and marks it, and
the collector does not walk a marked payload a second time. For a GraphQL entry
this list is the whole of the masking, with nothing behind it.

To mask exactly what you name and drop both built-in lists, say so:

```typescript
graphql: {
  sensitiveVariables: { replace: ['orderNote', 'internalRef'] },
}
```

That is the way to make a default term readable — a `pin` field that really is
a map pin, a `secret` column holding a room number. It applies to GraphQL
payloads only; other watchers keep masking whatever
`security.dataMasking.sensitiveParams` says.

:::info Changed in 0.10.0
Matching used to be a plain substring test, so the default list's `pin` masked
`shipping`, `shoppingCart`, `spinner`, `topping` and `isPinned`, and the
dashboard showed `***` for values the API never sent. If you added a short term
to `sensitiveVariables` and relied on it catching a name it appears inside —
`id` inside `identityDocument`, say — add the fuller name or a `*` wildcard.

`sensitiveVariables` also used to substitute for the default list rather than
adding to it. The difference was invisible, because the collector masked the
defaults afterwards regardless; now that it does not, the option does what it
reads as. Use `{ replace: [...] }` for the old behaviour.
:::

Customize sensitive variable detection:

```typescript
NestLensModule.forRoot({
  watchers: {
    graphql: {
      sensitiveVariables: [
        'password',
        'secret',
        'myCustomSecret',
      ],
    },
  },
})
```

## Performance Considerations

- **Introspection**: Ignored by default to reduce noise
- **Sampling**: Use `samplingRate` for high-traffic APIs
- **Field tracing**: Enable only when debugging performance issues
- **Response capture**: Disabled by default to reduce storage

## Related Watchers

- [Request Watcher](./request) - See HTTP layer for GraphQL requests
- [Exception Watcher](./exception) - See resolver exceptions
- [Log Watcher](./log) - See logs during GraphQL execution
- [Query Watcher](./query) - See database queries during resolvers
