---
sidebar_position: 2
---

# Prisma Integration

Two watchers record Prisma:

| | Prisma 6.13 and earlier | Prisma 6.14 and later, 7 included |
|---|---|---|
| **Query watcher** — `query` entries | automatic, as `Model.operation` | the SQL, once the client logs queries |
| **Model watcher** — `model` entries | `setupPrismaClient()` | `setupPrismaClient()` |

## Query Watcher

The query watcher is on by default. When the application bootstraps it looks
through every provider in the Nest container and attaches to each one that is a
Prisma client — a `PrismaService` that extends `PrismaClient` included — and to
`globalThis.prisma` if there is one. A client is attached once, however many
providers inject it.

### Prisma 6.14 and later: one constructor option

Prisma 6.14.0 removed `$use`, the middleware API, and a
[client extension](https://www.prisma.io/docs/orm/prisma-client/client-extensions)
does not change the client it extends — it returns a new one. What Prisma 6.14 and
7 offer an existing client is the `query` log event, and a client emits it only
when it was built with query logging:

```typescript
// prisma.service.ts
import { Injectable, OnModuleInit } from '@nestjs/common';
import { PrismaClient } from '@prisma/client';

@Injectable()
export class PrismaService extends PrismaClient implements OnModuleInit {
  constructor() {
    super({ log: [{ emit: 'event', level: 'query' }] });
  }

  async onModuleInit() {
    await this.$connect();
  }
}
```

Each query is then recorded with its SQL, how long it took and — where
[`captureParameters`](../watchers/query.md#parameters) is on, by default in
development, local and test — its parameters.
`log: ['query']` works as well, and also prints every query. A client built
without query logging is still subscribed to, records nothing, and NestLens says
so once at startup, with the line to add:

```text
1 Prisma client(s) were built without query logging, so their queries are not
being recorded. … log: [{ emit: 'event', level: 'query' }] …
```

Whether a `query` entry belongs to the request that ran it depends on the
engine; see [Requests and N+1 detection](#requests-and-n1-detection).

#### Failed queries

The `query` event says nothing of how a statement ended. Measured on Prisma
6.19.3 and 7.10.1: Prisma 7 sends no `query` event for a statement that fails,
and Prisma 6.14 to 6.19 sends one like any other. What both send for a failed
operation is an `error` log event naming the operation, which the watcher
records as its own entry — once per failed operation, nothing to configure:

```typescript
{
  type: 'query',
  payload: {
    query: 'user.create',                                        // the failed operation
    duration: 0,                                                  // Prisma does not say
    slow: false,
    source: 'prisma',
    error: 'Unique constraint failed on the fields: (`email`)',  // the message's last line
  }
}
```

The `error` is the last line of Prisma's message — the line that says what
failed — at most 500 characters. Not the rest: the message prints the call
site and the call itself, argument values included, above it. A validation
error, which runs no SQL, is recorded the same way.

The failure cannot be tied to the SQL: the `error` event names the operation,
not the statement, and the `query` event carries no outcome. So on Prisma 6.14
to 6.19 a failed statement also appears as its SQL, without the error, beside
the failed operation; on Prisma 7 only the operation appears.

#### Clients built with `$extends`

Nothing to add. A client built with `$extends` — once or many times, held by a
provider, or returned from a service's constructor — is recorded through the
client it was built from, which has the query log:

```typescript
@Injectable()
export class BackendPrismaService {
  constructor() {
    const base = new PrismaClient({ log: [{ emit: 'event', level: 'query' }] });
    // The provider Nest holds is this extended client; its queries are recorded.
    return base.$extends(softDelete).$extends(auditLog) as unknown as BackendPrismaService;
  }
}
```

An extended client hides `$on` and `$use`, but every extended client reaches
the client it was built from as `_originalClient` — measured on Prisma 6.19.3
and 7.10.1 — and that client's `query` and `error` events carry the extended
client's queries. The base and each of its extensions resolve to that one
client, so a query is recorded once however many of them are providers. The
query log option goes on the base client's constructor, as above; without it
NestLens says so at startup with the line to add. OpenTelemetry's
`@prisma/instrumentation` is not touched: NestLens listens to the log events,
not to Prisma's tracing.

#### Requests and N+1 detection

A query entry belongs to a request when Prisma raises its `query` event inside
the call that ran it, and that depends on which engine the client runs.
Measured on 6.19.3 and 7.10.1, eight operations each inside one request —
`findUnique`, `findMany`, `$queryRaw`, `$queryRawUnsafe`, a `$transaction`:

| Client | Events inside their request |
|---|---|
| Prisma 7 | all eight |
| Prisma 6, `engineType = "client"` and a driver adapter | all eight |
| Prisma 6, the Rust query engine (6's default) | none |

The Rust engine raises each event from native code, after the call's async
context is gone. Its queries are recorded, but belong to no request: a
request's page does not list them, and
[N+1 detection](../watchers/query.md#n1-detection), which counts per request,
cannot see them. NestLens says so once at startup, and the query watcher's
status says how many clients it concerns.

To keep them together on Prisma 6, switch the generator to the TypeScript
query compiler and pass a driver adapter — `@prisma/adapter-pg` for PostgreSQL:

```prisma
generator client {
  provider   = "prisma-client-js"
  engineType = "client"
}
```

```typescript
import { PrismaPg } from '@prisma/adapter-pg';

@Injectable()
export class PrismaService extends PrismaClient {
  constructor() {
    super({
      adapter: new PrismaPg({ connectionString: process.env.DATABASE_URL }),
      log: [{ emit: 'event', level: 'query' }],
    });
  }
}
```

Prisma 7 runs the query compiler and needs an adapter anyway. The model
watcher's entries belong to their request on every version.

### Prisma 6.13 and earlier

Nothing to set up: the watcher installs a `$use` middleware and records each
operation by name.

### Query Entry Data

```typescript
// Prisma 6.14 and later
{
  type: 'query',
  payload: {
    query: 'SELECT `main`.`User`.`id` FROM `main`.`User` WHERE `main`.`User`.`name` = ?',
    parameters: ['x'],
    duration: 3,
    slow: false,
    source: 'prisma',
  }
}

// Prisma 6.13 and earlier
{
  type: 'query',
  payload: {
    query: 'User.findMany',          // Prisma operation
    parameters: [{ where: { ... } }], // Operation arguments
    duration: 12,                     // milliseconds
    slow: false,
    source: 'prisma',
  }
}
```

On Prisma 6.13 and earlier, raw queries (`$queryRaw`, `$executeRaw`) have no model and are
recorded as `unknown.<action>`.

## Model Watcher (every Prisma version)

```typescript
NestLensModule.forRoot({
  watchers: {
    model: true,
  },
})
```

`setupPrismaClient()` returns the client to use: on Prisma 6.13 and earlier the
one it was given, with a middleware installed; on 6.14 and later a new, extended
one, and queries through the original are not recorded. With `watchers.model`
off it hands the same client back and installs nothing, so the service boots and
runs either way.

```typescript
// prisma.service.ts
import { Injectable, OnModuleInit } from '@nestjs/common';
import { PrismaClient } from '@prisma/client';
import { ModelWatcher } from 'nestlens';

@Injectable()
export class PrismaService implements OnModuleInit {
  client = new PrismaClient();

  constructor(private readonly modelWatcher: ModelWatcher) {}

  async onModuleInit() {
    await this.client.$connect();
    this.client = this.modelWatcher.setupPrismaClient(this.client);
  }
}
```

The client is held in a field rather than inherited, because `this` cannot be
replaced from inside its own method — see the
[Model watcher](../watchers/model.md#prisma-setup).

:::caution Two entries per operation
A client the query watcher can find — a provider such as a `PrismaService` that
extends `PrismaClient`, or `globalThis.prisma` — is recorded by it as well, so
passing that client to `setupPrismaClient()` gives each operation a `query`
entry and a `model` entry. The field in the example above is not a provider and
is recorded by the model watcher alone. If one entry is enough, set
`watchers.query: false` or leave the model watcher off.
:::

### Model Entry Data

```typescript
{
  type: 'model',
  payload: {
    action: 'create',      // find, create, update, delete, save
    entity: 'User',        // Prisma model name
    source: 'prisma',
    duration: 18,
    recordCount: 1,
    data: { /* captured if captureData: true */ },
    where: { id: 123 }
  }
}
```

## Configuration

### Query Watcher Config

```typescript
NestLensModule.forRoot({
  watchers: {
    query: {
      enabled: true,
      slowThreshold: 100,  // milliseconds
      ignorePatterns: [
        /AuditLog/,        // the SQL on 6.14+, `AuditLog.findMany` on 6.13 and earlier
      ],
      // N+1 detection, on by default; see "Requests and N+1 detection" above
      nPlusOne: { minRepeats: 5, minTotalDuration: 50 },
    },
  },
})
```

### Model Watcher Config

```typescript
NestLensModule.forRoot({
  watchers: {
    model: {
      enabled: true,
      ignoreEntities: ['Migration', 'Log'],
      captureData: false, // Don't capture sensitive data
    },
  },
})
```

## Troubleshooting

### Queries Not Appearing

1. **Check the startup log.** The query watcher logs
   `Prisma query watcher attached to N client(s)`; no such line means no
   provider in the container was a Prisma client.
2. **On Prisma 6.14 and later, look for the warning** that a client was built without
   query logging, and add `log: [{ emit: 'event', level: 'query' }]` to its
   constructor.
3. **Use the returned client.** With the model watcher on Prisma 6.14 and later, only
   queries through the client `setupPrismaClient()` returned are recorded.

## Next Steps

- Compare with [TypeORM Integration](./typeorm.md)
- Learn about [Custom Integrations](./custom-integrations.md)
- Configure [Advanced Filtering](/docs/advanced/filtering-entries.md)
