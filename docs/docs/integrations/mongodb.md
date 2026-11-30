---
sidebar_position: 3
---

# MongoDB Integration

The query watcher records MongoDB commands — through Mongoose and through the
native `mongodb` driver alike — as `query` entries, with `source: 'mongodb'`.
They appear in the Queries tab beside TypeORM's and Prisma's, on the detail page
of the request that ran them, and under the same `slowThreshold`,
`ignorePatterns` and filters.

What is read is the driver's own
[command monitoring](https://www.mongodb.com/docs/drivers/node/current/monitoring-and-logging/monitoring/#command-events):
a `MongoClient` created with `monitorCommands: true` reports every command it
sends, how long the server took to answer and whether it failed. Mongoose runs
every operation through one such client, so one option covers both. Nothing is
wrapped or patched.

## Setup

Pass `monitorCommands: true` where the client is created. That is the only
step: at bootstrap the watcher finds every Mongoose connection and `MongoClient`
among the application's providers, in any module, and records each client once
however many connections share it (`useDb()` included).

### Mongoose with `@nestjs/mongoose`

```typescript
@Module({
  imports: [
    NestLensModule.forRoot(),
    MongooseModule.forRoot('mongodb://localhost:27017/app', { monitorCommands: true }),
  ],
})
export class AppModule {}
```

With `forRootAsync`, return it from the factory:

```typescript
MongooseModule.forRootAsync({
  inject: [ConfigService],
  useFactory: (config: ConfigService) => ({
    uri: config.getOrThrow('MONGODB_URI'),
    monitorCommands: true,
  }),
}),
```

Every named connection is found the same way. Measured with `@nestjs/mongoose`
12.0.2 and Mongoose 9.13: `forRoot` and `forRootAsync` both record.

### The native driver

Provide the client — under any token — created with the option:

```typescript
@Module({
  providers: [
    {
      provide: 'MONGO_CLIENT',
      useFactory: () =>
        new MongoClient(process.env.MONGODB_URI!, { monitorCommands: true }).connect(),
    },
  ],
})
export class DatabaseModule {}
```

### A client outside the container

A connection opened with `mongoose.connect()`, or a client held in a module-level
variable, is not a provider, so nothing finds it. Provide it under
`NESTLENS_MONGO_CLIENT`:

```typescript
import { NESTLENS_MONGO_CLIENT } from 'nestlens';

await mongoose.connect(process.env.MONGODB_URI!, { monitorCommands: true });

@Module({
  providers: [{ provide: NESTLENS_MONGO_CLIENT, useValue: mongoose.connection }],
})
export class AppModule {}
```

Any token works the same way; this one also makes NestLens warn when what it
holds is neither a `MongoClient` nor a Mongoose connection. A Mongoose
connection has to have been opened — `connect()` or `createConnection(uri)`
called — before the application bootstraps; one that has no client yet is
reported, not waited for.

## monitorCommands

The option is off by default, and it cannot be switched on later: measured on
driver 4.17, 5.9, 6.22 and 7.9, setting `client.monitorCommands = true` after
`connect()` emits nothing, not even for connections the pool opens afterwards —
they copy the option when the client connects. So NestLens does not try. A
client it finds without the option is reported instead, at startup and in the
watcher's status:

```text
1 MongoDB client(s) were created without monitorCommands, so the driver reports
none of their commands. Pass it where the client is created —
MongooseModule.forRoot(uri, { monitorCommands: true }) or
new MongoClient(uri, { monitorCommands: true }); setting it after connect() has no effect.
```

With the option on, the driver builds two events for every command — the
command document on one, the reply on the other — whether or not anything
listens (read from the driver's `Connection.sendCommand`, 6.22). Where
NestLens is switched off, leave the option off as well, from the same setting.

## What is recorded

One entry per command, when its reply arrives:

```typescript
{
  type: 'query',
  payload: {
    query: 'users.find({ email: ?, age: { $gt: ? } })', // collection, command, shape
    // Only where captureParameters is on: by default development, local and test.
    parameters: [{ find: 'users', filter: { email: 'ada@example.com', age: { $gt: 30 } }, limit: 1 }],
    duration: 3,                    // the driver's measurement, in ms
    slow: false,                    // duration > slowThreshold
    source: 'mongodb',
    connection: 'app',              // the database
    // error: '11000: E11000 duplicate key error …'  when it failed
  },
  requestId: '…',                   // the request it started in
}
```

- **`query`** says what was asked, with every value replaced by `?`: the
  collection, the command and the shape of its filter, update or pipeline. An
  array of values is one `[?]`, so `$in` with three ids and with thirty read
  the same.

  | Command | `query` |
  | --- | --- |
  | `find`, `count` | `users.find({ email: ? })` |
  | `aggregate` | `orders.aggregate([{ $match: { status: ? } }, { $group: { _id: ? } }])` |
  | `update` | `users.update({ _id: ? }, { $set: { name: ? } })`, `×3` for three statements |
  | `delete` | `sessions.delete({ token: ? })` |
  | `insert` | `users.insert(2 documents)` |
  | `findAndModify`, `distinct` | `users.findAndModify({ _id: ? }, { $inc: { n: ? } })`, `users.distinct(city, {})` |
  | `getMore`, `createIndexes`, `drop`, … | `users.getMore` |
  | anything else | its name: `dropDatabase`, `listCollections` |

- **`parameters`** is recorded only where
  [`watchers.query.captureParameters`](../watchers/query.md#parameters) is on —
  by default `development`, `local` and `test` — and is then the command
  document as the driver sent it, without what
  the driver adds to every command — the session (`lsid`), the cluster time and
  its signature, the transaction number, `$db`, the read preference and the
  server API. A BSON value is written as the shell writes it —
  `new ObjectId("6b0c35caaf4fb7d48912d137")`, `new Long("5")`,
  `new Decimal128("1.50")` — and binary data as its size, `Binary(2048 bytes)`,
  never its bytes. A document larger than 64 KB is recorded as its size:
  `{ _truncated: true, _size }`.
- **`duration`** is the time the driver measured between sending the command
  and reading its reply.
- **`error`**, on a failure: the server's code name and code, then the first
  line of its message, at most 500 characters (code points) —
  `CommandNotFound (59): no such command: 'nope'`. A write the server refused
  inside a command that succeeded is a failure too: an insert that hits a unique
  index has `ok: 1` and `writeErrors` in its reply, and is recorded as
  `11000: E11000 duplicate key error …`, `(and 2 more)` when there were three.
  So is a `writeConcernError`. The entry is tagged `FAILED` and `ERROR`, and
  every MongoDB entry `MONGODB`. The `queryTypes` filter reads SQL verbs, so it
  matches none of them; filter by `sources=mongodb` instead.

### Which request a command belongs to

A command is tied to the request it started in. On driver 6 and 7 the events
run in the async context of the operation that sent the command — measured: 0
of 400 concurrent finds over a two-connection pool saw another request. On
driver 4 and 5 — Mongoose 6 and 7 — the pool hands a command to a connection
from whichever operation's callback is running, and 397 of 400 saw another
request's context. A command recorded there is tied to no request, never to
the wrong one; upgrading to Mongoose 8 or the 6.x driver ties them.

### N+1 detection

A command tied to a request is counted by
[N+1 detection](../watchers/query.md#n1-detection) like a SQL statement, by its
recorded shape: a `findOne` per order line is `products.find({ sku: ? })` each
time, and eight of them in one request make the request list it under
`nPlusOne` and tag each run `N+1`, with the same `minRepeats` and
`minTotalDuration`. A cursor's `getMore` round trips belong to one query and
are not counted, nor are `commitTransaction` and `abortTransaction`. On driver 4
and 5, where a command belongs to no request, nothing is counted. Measured
through the native driver 6 and Mongoose 9 against MongoDB 7.

## What is left out

| Commands | Why |
| --- | --- |
| `authenticate`, `saslStart`, `saslContinue`, `getnonce`, `logout`, `copydb`, `copydbgetnonce`, `copydbsaslstart` | Authentication: the payloads are credentials. |
| `createUser`, `updateUser` | They carry the password (`pwd`). |
| `hello`, `isMaster` | The handshake and heartbeats; a handshake can carry `speculativeAuthenticate`. |
| `ping`, `endSessions`, `killCursors` | What the driver sends on its own to check a server and clean up sessions and cursors. |

The driver already empties the document of the authentication and user
commands before it reports them, and does not report the handshake at all;
they are left out here by name all the same, so no driver version can put one
in storage. `getMore` is recorded: each is a round trip a cursor makes to fetch
its next batch, and a loop that walks a large cursor shows as many of them.

To leave out more, match the `query` text with `ignorePatterns`:

```typescript
NestLensModule.forRoot({
  watchers: { query: { ignorePatterns: [/^audit_log\./, /^listCollections$/] } },
})
```

## Masking

The command document is your application's data. It is recorded only where
`watchers.query.captureParameters` is on, and there `parameters` is a
container and every field in it is masked by name, at any depth, as a request
body is: the `password` of an inserted document is stored as `***REDACTED***`
by default, and a term you add to `sensitiveParams` — `email`, say — masks that
field in every filter, update and document. See
[Data Masking](../security/data-masking.md#what-a-term-is-compared-with).

`query` holds no values, only field names and operators, and is NestLens's own
field: only the term `query` itself masks it. A field name built from data —
`{ ['prefs.' + email]: 1 }` — is a field name all the same, and stays in it. `error` is the server's text and
can quote a value — a duplicate key error names the key it refused,
`dup key: { email: "ada@example.com" }` — as SQL drivers' messages do. Where
[parameters are not recorded](../watchers/query.md#parameters) — by default
outside `development`, `local` and `test` — the command document is left out,
and the duplicate key keeps its index and field names and loses its values:
`index: tenant_1_email_1 dup key: { tenant: ***REDACTED***, email: ***REDACTED*** }`,
a string, a number, an `ObjectId(…)` or a nested document alike (measured on
MongoDB through the native driver 6).

## Supported versions

| | Recorded | Tied to its request |
| --- | --- | --- |
| Driver 6 and 7 (Mongoose 8 and 9) | yes | yes |
| Driver 4 and 5 (Mongoose 6 and 7) | yes | no |
| Driver 3 and earlier (Mongoose 5) | not supported | — |

NestLens requires neither package: a client is recognised by its shape, so the
copy your application installed is the one recorded, wherever it sits. The test
suite runs driver 6.22 and Mongoose 9.13 (driver 7.9) against a MongoDB 7
server in CI; 4.17 and 5.9 were measured by hand.

## Troubleshooting

`GET /nestlens/__nestlens__/api/watchers` and the startup report say which of
these applies:

- **`Recording the queries of 1 MongoDB client.`** — it works. No entries means
  no commands were sent, or `ignorePatterns` matched them.
- **`… were created without monitorCommands …`** — add the option where the
  client is created, [as above](#monitorcommands).
- **`… had not been opened when the application bootstrapped …`** — open the
  Mongoose connection before `NestFactory.create()`.
- **`No TypeORM DataSource, Prisma client or MongoDB client was found …`** — the
  client is not a provider: provide it under
  [`NESTLENS_MONGO_CLIENT`](#a-client-outside-the-container).
