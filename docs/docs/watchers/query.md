---
sidebar_position: 3
---

# Query Watcher

The Query Watcher monitors database queries executed by your application, supporting TypeORM, Prisma and MongoDB — Mongoose and the native driver. It tracks query performance, identifies slow queries, and provides insights into database operations.

## What Gets Captured

- SQL query, operation name, or MongoDB command with its values left out
- Query parameters, or the MongoDB command document — by default only in
  `development`, `local` and `test`; see [Parameters](#parameters)
- Execution duration (milliseconds)
- Slow query flag (configurable threshold)
- Source (TypeORM, Prisma or MongoDB)
- TypeORM connection name, or the MongoDB database
- Request correlation ID
- N+1s: a statement one request ran over and over, [tagged and named](#n1-detection)

## Configuration

```typescript
NestLensModule.forRoot({
  watchers: {
    query: {
      enabled: true,
      slowThreshold: 100, // milliseconds
      ignorePatterns: [
        /^SELECT pg_/,           // PostgreSQL system queries
        /^SHOW /,                // MySQL SHOW queries
        /information_schema/,    // Schema queries
      ],
    },
  },
})
```

## Configuration Options

| Option | Type | Default | Description |
|--------|------|---------|-------------|
| `enabled` | boolean | `true` | Enable/disable query tracking |
| `slowThreshold` | number | `100` | Threshold in ms to mark queries as slow |
| `ignorePatterns` | RegExp[] | `[]` | Patterns to exclude from tracking |
| `captureParameters` | boolean | on in `development`, `local`, `test` | Record each statement's [parameters](#parameters), or a MongoDB command's document; `true` everywhere, `false` nowhere |
| `nPlusOne` | boolean \| object | `true` | [N+1 detection](#n1-detection); `false` turns it off |
| `nPlusOne.minRepeats` | number | `5` | Runs of one statement in one request that make an N+1; at least 2 |
| `nPlusOne.minTotalDuration` | number | `50` | Milliseconds those runs have to take between them |
| `explain` | boolean \| object | on in `development`, `local`, `test` | [Query plans](#query-plans-explain) on request; `false` turns it off |
| `explain.allowedEnvironments` | string[] \| null | `['development', 'local', 'test']` | Where plans may be asked for, as `replay.allowedEnvironments`; `null` everywhere |

## Parameters

The values a statement ran with are user data: an email in a lookup, a password
hash in an `INSERT`, a token in a session query. They are recorded where a plan
may be asked for by default — `development`, `local` and `test`, read from the
variable `authorization.environmentVariable` names (`NODE_ENV` by default, and
`development` when it is unset) — and left out everywhere else. The statement is
recorded either way, with its placeholders.

:::caution An unset variable counts as development
A deployment that does not set `NODE_ENV` (or the variable
`authorization.environmentVariable` names) is `development` to NestLens, as it
is to the dashboard's own environment gate and to query plans, and records
parameters. Set `NODE_ENV=production`, or `captureParameters: false`.
:::


```typescript
NestLensModule.forRoot({
  watchers: {
    query: {
      // Staging, where the data is not real: record them there too.
      captureParameters: process.env.APP_ENV === 'staging',
    },
  },
})
```

This is the default [OpenTelemetry's database conventions](https://opentelemetry.io/docs/specs/semconv/database/database-spans/)
set: a parameterised statement is recorded, and its parameter values
(`db.query.parameter.<key>`) are opt-in, "since values may contain PII or
sensitive details". Sentry's SDKs leave SQL bindings out unless asked
(`sql_bindings: false` in sentry-laravel). Laravel Telescope, a development
tool, records them — which is what the default does in development.

Where they are recorded, a value bound to a column a masking term covers is
masked — `"password" = $1`, `INSERT INTO "user" ("email", "password") VALUES
($1, $2)` — and so is a value no column is read beside, in a statement that
mentions such a name (`crypt($1, …)` next to `"password"`), and every value
of a statement on a table a term covers (`"password_resets"."code" = $1`), as
[Data Masking](../security/data-masking.md#query-parameters) describes. A MongoDB command's document holds
its values, so it follows the same setting; the command's shape, values taken
out, is always recorded.

Without parameters a [plan](#query-plans-explain) of a statement with
placeholders can only be the generic one, which Postgres 12 and later make;
MySQL, MariaDB and SQLite refuse it with `missing-parameters`. Turn
`captureParameters` on where you ask for plans there.

### Where parameters are not recorded

The values do not reach storage by the two other ways they used to:

- **Inlined literals.** The statement is recorded with each literal replaced
  by `?`, as OpenTelemetry sanitises `db.query.text`: strings (`'…'`, `N'…'`,
  `E'…'`, `$$…$$`) and numbers. A comment keeps its place and loses what is in
  it, as `/* ? */` whichever kind it was — a `--` or MySQL `#` line comment
  too, since the statement is shown on one line and a line comment there would
  read as if the rest were commented out — because a comment carries values as readily
  as a string does (`/* user=ada@example.com */`, sqlcommenter's tags).
  Identifiers, keywords and placeholders stay, so a parameterised statement —
  what TypeORM and Prisma send — is unchanged but for its inlined numbers
  (Prisma's `1=1` reads `?=?`).

  The statement is read in its connection's dialect, which the watcher takes
  from the TypeORM `type` or the Prisma provider:

  | Dialect | `"…"` | `#` | `\` in `'…'` |
  | --- | --- | --- | --- |
  | Postgres | a name, kept | an operator | a character |
  | SQLite on better-sqlite3 (TypeORM `better-sqlite3`, `@prisma/adapter-better-sqlite3`) | a name, kept | a character | a character |
  | Other SQLite (Prisma 6's Rust engine, TypeORM `sqlite`, `sqljs`, …) | a value | a character | a character |
  | MySQL, MariaDB | a value | starts a comment | an escape |
  | Not known (a custom integration) | the rest is `?` | the rest is `?` | the rest is `?` |

  better-sqlite3 is built with `SQLITE_DQS=0`, where `"…"` can only be a name;
  Prisma 6's Rust engine takes `SELECT "x"` as the string `x` (both measured).
  From an unterminated quote or comment the rest of the statement is one `?`.
  The entry says `literalsRemoved: true` when anything was replaced, and a plan
  of it is refused with `literals-removed`: the text that ran is not there to
  plan. N+1 detection counts the statement as it ran, and the N+1 a request's
  entry names is read from the sanitised statement, so it carries no value
  either.
- **The value a failure quotes.** The error line keeps names and loses values:
  `Duplicate entry '***REDACTED***' for key 'users.email'`, `Incorrect integer
  value: '***REDACTED***' for column 'age'`, `invalid input syntax for type
  integer: "***REDACTED***"`, `invalid input value for enum role:
  "***REDACTED***"`, `Key (email)=(***REDACTED***) already exists.` (and
  `… is still referenced from table`, both keys of `… conflicts with existing
  key …`), `Failing row contains (***REDACTED***).`,
  `value "***REDACTED***" is out of range for type integer`, `column
  "***REDACTED***" does not exist` — a column named in double quotes is often a
  value someone meant as a string; one a constraint's message names, as in
  `null value in column "name" of relation "users"`, stays — SQL Server's `The duplicate key value
  is (***REDACTED***).`, and MongoDB's `E11000 … dup key: { email:
  ***REDACTED*** }`, its field names kept. SQLite and Prisma (`Unique constraint failed on the
  fields: (`email`)`) quote none. Formats other than these are kept as the
  driver wrote them. `value "…"`, `column "…"` and `Key (…)=(…)` are words an
  application logs too, and are read only with the text Postgres follows them
  with — `" is out of range for type`, `" does not exist`, `) already exists`
  — so `Feature flag value "checkout_v2" is now enabled` is kept as it was.
  The other openings are a driver's alone: in a message cut before its value
  ends, the rest of the line goes with the value. A value holding a newline is
  taken out to the line where it closes, four lines below at most.
- **The same error, wherever else it is recorded.** A failed query's message
  reaches more entries than the query's: the exception the request ended in
  (its message, its stack, its cause's), the failed request's
  `responseBody.error`, every log line (the one Nest's ExceptionsHandler logs
  for it among them), a GraphQL operation's errors and their `extensions` —
  Apollo's `stacktrace` — a batch's `errors`, and a job's or a schedule's
  `error`. The collector takes the same values out of each, by the same
  setting. Nest 11 logs the error as `util.inspect` prints it, with its own
  fields after the stack, and a thrown plain object is recorded as its JSON;
  in either form a statement field — TypeORM's `query`, mysql2's `sql`, pg's
  `internalQuery` and `where` — reads with its literals replaced by `?`, the
  values it was bound with — TypeORM's `parameters`, Knex's `bindings` — read
  `***REDACTED***`, and pg's `detail` loses its value too. Those fields are
  read only in a text that is a database's error: one holding
  `QueryFailedError`, `driverError`, `sqlMessage`, `sqlState`, `errno`, an
  error `code` (mysql2's `ER_…` or a five-character SQLSTATE such as `23505`),
  Prisma's invocation header, or a driver message of the formats above. An
  application's own `{ query: "red shoes size 42", where: "Berlin" }` stays
  as it was. A thrown object's
  JSON is read before it is cut to 500 characters, so a value the cut would
  split goes whole. A Prisma message
  prints the call it refused, argument values included, between its
  ``Invalid `prisma.user.create()` invocation`` header and the line that says
  what failed: the call is replaced by `***REDACTED***` there, and the header
  and that line stay. A log's `metadata` is the application's data and is
  left to [masking by name](../security/data-masking.md#how-a-field-name-is-matched):
  a driver's message logged as `{ sqlMessage: e.message }` keeps its value
  unless the key is a masking term.

Where they are recorded, both stay as they ran.

The dashboard says so on a query's page: a statement whose literals were
replaced reads *Values removed — parameters are not recorded in this
environment*, and its **Explain** button is off with the reason. One recorded
without parameters keeps it, and says that Postgres 12 and later plan it
generically while MySQL, MariaDB and SQLite refuse a statement with
placeholders.

### When parameters are not recorded

Where `captureParameters` is off — by default outside `development`, `local`
and `test` — every entry lists its parameters under `payload.notCaptured`:
`{ field: 'parameters', option: 'watchers.query.captureParameters' }`. The
dashboard adds a *Parameters* row saying *Not captured — captureParameters is
off for the Query watcher*, beside the *Values removed* row of a statement
whose literals were replaced.

## Payload Structure

```typescript
interface QueryEntry {
  type: 'query';
  payload: {
    query: string;              // SQL query or operation name
    parameters?: unknown[];     // Query parameters, when captureParameters is on
    literalsRemoved?: boolean;  // true when the statement's literals were replaced with ?
    duration: number;           // Execution time (ms)
    slow: boolean;              // True if duration > slowThreshold
    source?: string;            // 'typeorm', 'prisma' or 'mongodb'
    connection?: string;        // TypeORM DataSource name; MongoDB database; Prisma has none
    stack?: string;             // Never set by the watcher; for a custom integration
    error?: string;             // When it failed: the message's first line (≤ 500 chars)
    notCaptured?: { field: string; option: string }[]; // What a capture option kept out
  };
}
```

## Usage Example

### TypeORM Integration

The Query Watcher automatically hooks into TypeORM when the module is initialized.

**How it works.** On `OnApplicationBootstrap`, the watcher walks the NestJS DI container via `DiscoveryService`, finds every `DataSource` instance, and attaches itself through TypeORM's official extension points:

- A subscriber implementing `EntitySubscriberInterface.afterQuery` captures every query the QueryRunner broadcasts, with the exact `executionTime` it reports, and a failure with its error.
- A wrapper around `DataSource.logger` (composing the user-supplied logger when present) catches `logQueryError`, so a failure is recorded even on drivers whose error handling skips the broadcast — TypeORM 0.3's better-sqlite3 driver is one.
- Each execution is recorded once, whichever of its reports arrive: the broadcast, `logQuerySlow` past `maxQueryExecutionTime`, `logQueryError` on a failure. Drivers report in different orders — better-sqlite3, CockroachDB and sql.js log a slow query before the broadcast; MySQL and SQLite log it as slow before they look at its error, so a slow failure (on MySQL, every timeout) reports slow, error, failed broadcast; PostgreSQL, Oracle, SAP, SQL Server, Spanner and the mobile drivers broadcast first — and the watcher reads each DataSource's reports in its driver's order. Two executions, even of the same SQL with the same parameters run concurrently, are two records, and one never takes the other's failure. TypeORM broadcasts a failure without an execution time, so a failed query's duration is the slow report's when there is one, else 0. A slow statement nothing broadcasts — Spanner's `updateDDL` — is recorded from `logQuerySlow` alone. `slow` always comes from `slowThreshold`, not from `maxQueryExecutionTime`. TypeORM 0.3's SQL Server driver broadcasts a failed query as a success and logs its error after an `await`, so there it is recorded as both — every `afterQuery` subscriber sees the same two events; TypeORM 1.x broadcasts success only once the query has succeeded, so upgrading removes it; so is a SAP 0.3 INSERT whose `CURRENT_IDENTITY_VALUE()` follow-up fails. On Expo, which awaits between the broadcast and `logQuerySlow`, a slow query can be recorded twice when another query reports in between.
- A failed query's entry has `error`: one line of the error's message, cut at 500 characters (code points) — the first for SQL drivers; for Prisma its code and the message's last line, since its first is an `Invalid … invocation` header. On Prisma 6.14 and later a failed operation is recorded from Prisma's `error` log event, under the operation's name — see [Prisma: failed queries](../integrations/prisma.md#failed-queries). Not the rest: Prisma's messages print the rejected call's argument values — a password among them — between the header and the last line. The line kept can quote a value (MySQL's `Duplicate entry '…' for key`); where [parameters](#parameters) are not recorded, the value is [taken out](#where-parameters-are-not-recorded). The dashboard marks a failed query, and the entry is tagged `FAILED` and `ERROR`.
- A `Symbol.for('nestlens:typeorm-query-watcher-attached')` marker prevents double-attachment when the same DataSource is registered under multiple DI tokens (a common occurrence with `@nestjs/typeorm`).

Multiple DataSources are supported transparently — each one is detected and tracked independently, with the entry's `connection` field set to the DataSource's `name` (or `'default'` if unnamed).

**Driver caveat.** TypeORM 0.3.x's `better-sqlite3` driver raises prepare-statement failures (e.g. "no such table") outside its `try` block, so neither the broadcast nor `logQueryError` fires for that specific class of error. Runtime errors (a unique constraint, say) and every successful query are captured normally; the gap is upstream in TypeORM 0.3's better-sqlite3 driver, and TypeORM 1.x moved the prepare inside the `try`.

**Usage:**

{/* snippet: skip */}

```typescript
// Your entities and repositories work as normal
@Entity()
export class User {
  @PrimaryGeneratedColumn()
  id: number;

  @Column()
  name: string;
}

// All queries are automatically tracked
@Injectable()
export class UserService {
  constructor(
    @InjectRepository(User)
    private userRepository: Repository<User>,
  ) {}

  async findAll() {
    // This query will be tracked automatically
    return this.userRepository.find();
  }

  async findOne(id: number) {
    // Slow queries will be flagged if duration > threshold
    return this.userRepository.findOne({ where: { id } });
  }
}
```

### Prisma Integration

At bootstrap the watcher attaches to every provider that is a Prisma client —
a client built with `$extends` included, through the client it was built from
([details](../integrations/prisma.md#clients-built-with-extends)) — and to
`globalThis.prisma` if there is one. On Prisma 6.14 and later, 7 included, the
client has to be built with query logging, and is then recorded as SQL; on
Prisma 6.13 and earlier there is nothing to set up, and operations are recorded
by name.

{/* snippet: skip */}

```typescript
// prisma.service.ts — the constructor is what Prisma 6.14+ and 7 need
@Injectable()
export class PrismaService extends PrismaClient {
  constructor() {
    super({ log: [{ emit: 'event', level: 'query' }] });
  }
}

// Your queries are automatically tracked
@Injectable()
export class UserService {
  constructor(private prisma: PrismaService) {}

  async findAll() {
    // Prisma ≤ 6.13: "User.findMany"; 6.14+ and 7: the SELECT it ran
    return this.prisma.user.findMany();
  }

  async create(data: CreateUserDto) {
    // Prisma ≤ 6.13: "User.create"; 6.14+ and 7: the INSERT it ran
    return this.prisma.user.create({ data });
  }
}
```

A Prisma 6.14+ or 7 client built without query logging records nothing, and
NestLens says so once at startup with the option to add. See
[Prisma Integration](../integrations/prisma.md).

### MongoDB Integration

Mongoose and the native driver are recorded from the driver's command
monitoring, which the client has to be created with:

{/* snippet: skip */}

```typescript
MongooseModule.forRoot('mongodb://localhost:27017/app', { monitorCommands: true })
// or
new MongoClient(uri, { monitorCommands: true })
```

Every Mongoose connection and `MongoClient` among the providers is then found
at bootstrap, and each command recorded as its collection, command and shape —
`users.find({ email: ? })` — with the command document in `parameters` and the
database in `connection`. A client created without the option is reported, at
startup and in the watcher's status. Authentication and the driver's own
heartbeats are never recorded. See [MongoDB Integration](../integrations/mongodb.md).

### Identifying Slow Queries

```typescript
NestLensModule.forRoot({
  watchers: {
    query: {
      slowThreshold: 50, // Flag queries slower than 50ms
    },
  },
})

// Slow queries will be marked with slow: true in the dashboard
```

## N+1 Detection

An N+1 is one statement run once per row of something the request already
read: a list of orders, then a `SELECT` for each order's customer. Each run is
fast, so none of them is slow; together they are most of the request. The
watcher finds them as they run, with the rule
[Sentry](https://docs.sentry.io/product/issues/issue-types/performance-issues/n-one-queries/)
uses:

- the same statement, compared by its **fingerprint**, run at least
  `minRepeats` times (default 5) in one request,
- the runs taking at least `minTotalDuration` milliseconds between them
  (default 50).

The fingerprint is the statement with its values taken out, so `WHERE id = 1`
and `WHERE id = 27` are one statement: literals, booleans and every
placeholder style (`$1`, `?`, `:name`, `@p0`) become `?`; an `IN` list or a
`VALUES` row of any length becomes one `(?)`, and repeated rows one row;
comments go, sqlcommenter's included; whitespace is collapsed and the text
lowercased. Quoted identifiers and `NULL` stay. Transaction statements
(`BEGIN`, `COMMIT`, `SAVEPOINT`, …) and failed operations are not counted.
A MongoDB command is counted by the shape it is recorded as, which has no
values in it already — `products.find({ sku: ? })` — leaving out a cursor's
`getMore` and a transaction's commit and abort; see
[MongoDB: N+1 detection](../integrations/mongodb.md#n1-detection).
Runs side by side count as well as runs one after another: `Promise.all` over
the rows sends the database the same number of statements, and so does a
GraphQL resolver per list item.

A request here is any request context: an HTTP request, and a message a
microservice handler or a WebSocket gateway handled, each of which opens one.
A context is let go when its entry is recorded or its response is done, so an
`ignorePaths` route, NestLens's own API or a request a guard turned away is
counted and then forgotten rather than held until the bound pushes it out.

When a statement crosses the threshold:

- every run of it in that request is tagged `N+1` — the runs recorded before
  the decision too, as soon as it is made;
- the request's entry lists it under `payload.nPlusOne` — `{ query, count,
  duration }`, the fingerprint, how many times it ran and how long the runs
  took in all — and is tagged `N+1`; so does a `message` or `websocket` entry,
  whose page has the same callout.

```typescript
NestLensModule.forRoot({
  watchers: {
    query: {
      // A local database answers in a millisecond or less: count every repeat.
      nPlusOne: { minRepeats: 5, minTotalDuration: 0 },
    },
  },
})
```

The 50 ms default keeps production quiet; on a development machine, where a
query takes under a millisecond, it is rarely reached. `minTotalDuration: 0`
reports every statement repeated five times.

On the dashboard, a request with an N+1 opens with a callout naming each
statement, how many times it ran and for how long, with a link to its runs;
the Requests and Queries pages have an **N+1 Only** switch, and the `N+1` tag
filters either. Through the API, `GET requests?nPlusOne=true` and
`GET queries?nPlusOne=true&requestId=…` — which the MCP tools `get_requests`
and `get_queries` take as well.

What it costs and what it holds: a fingerprint per query inside a request and
a map lookup or two. It follows at most 1,000 requests at once, 100 distinct
statements in each and 20,000 statements and undecided runs in all, and lets
go of a request when its entry is recorded, after ten minutes, or sooner when
newer requests need the room. A request it let go of loses its findings, not
the application's memory.

What it does not see:

- a query outside a request — a job, a scheduled task, a bootstrap seed — has
  no request to count it against;
- a Prisma client on Prisma 6's Rust query engine, whose queries arrive
  outside their request: see
  [Prisma: requests and N+1 detection](../integrations/prisma.md#requests-and-n1-detection);
- a request that ran more than 100 distinct statements: the rest of them are
  not followed.

## Query Plans (EXPLAIN)

A slow query's detail page has an **Explain** button: NestLens asks the
database that ran the query how it plans it, and shows the answer. The same
is `GET __nestlens__/api/queries/:id/explain`, and the MCP tool
`explain_query`. Nothing is planned until someone asks.

```json
{
  "data": {
    "entryId": 42,
    "database": "postgres",
    "statement": "SELECT \"user\".\"id\" FROM \"user\" WHERE \"user\".\"email\" = $1",
    "format": "json",
    "plan": "[\n  {\n    \"Plan\": {\n      \"Node Type\": \"Index Scan\", …",
    "generic": false,
    "truncated": false
  }
}
```

### What is sent, and what is not

The plan is asked of your own database on your application's own connection,
so what reaches it is narrow:

- **Only a query NestLens recorded.** The request names an entry by id; it
  never carries SQL. The statement is the one recorded, and the parameters are
  the ones recorded with it.
- **Only one statement that reads.** Before anything is sent, the statement is
  read as the database reads it — outside quotes, literals and comments — and
  has to be one `SELECT`, or a `WITH` whose parts only select, with at most a
  trailing `;`. Refused, with the reason: any other statement; more than one; a
  data-modifying `WITH`, `SELECT … INTO` and `FOR UPDATE`; a line comment (the
  statement was recorded on one line, so what followed the comment is inside it
  now); MySQL's executable `/*! … */`; a backslash inside a quoted part, where
  Postgres and MySQL disagree about where the quote ends. On Postgres any `;`
  but one at the end is refused, even inside a literal. Names are read as
  Postgres reads them — `$` continues a name, and a letter outside ASCII is a
  letter — so `x$a$` is a name, not a quote opening. Block comments are taken
  out of what is sent.
- **One statement, as far as the database is concerned too.** The reading
  above is the first check, not the only one. On Postgres the plan is sent
  prepared — in the extended protocol, on the driver's own client — so
  Postgres itself refuses a second statement ("cannot insert multiple
  commands into a prepared statement"), whatever the reading missed. TypeORM
  sends a statement without parameters in the simple protocol, which runs
  every statement in it; measured on Postgres 17 before this was so, a `COMMIT`
  and a `DELETE` smuggled after the `EXPLAIN` both ran. Prisma prepares raw
  statements on its Rust engine; on the client engine (Prisma 7, or 6 with
  `engineType = "client"`) it sends one without parameters unprepared, so a
  plan without parameters is refused there (`unprepared-statement`). A MySQL
  or MariaDB DataSource configured with `multipleStatements` is refused
  (`several-statements-allowed`); `mysql2` and better-sqlite3 run one
  statement per call otherwise.
- **`EXPLAIN`, never `EXPLAIN ANALYZE`.** `EXPLAIN` plans the statement without
  running it. `ANALYZE` runs it — a SELECT's volatile functions included — so
  it is not offered; the entry's duration already says how long the run took.
- **Read-only, and time-limited.** On Postgres inside `BEGIN TRANSACTION READ
  ONLY` with `SET LOCAL statement_timeout = 5000`, rolled back; on MySQL and
  MariaDB inside `START TRANSACTION READ ONLY`, rolled back. Everywhere the
  answer is given up after 5 seconds, and the connection goes back to its pool
  when the database finishes.
- **Bounded.** A plan is cut at 100,000 characters (`truncated: true`); a
  database's refusal is returned as its first line, at most 500 characters,
  and never with the connection's settings. The plan is not stored.
- **Behind NestLensGuard**, like every other route, and logged
  (`Planned query entry 42 on postgres`).
- **Only from the dashboard's own origin, or from no browser at all.** It is
  a `GET`, but it runs a statement on your database, so it takes the
  cross-site checks the routes that change something take: `Sec-Fetch-Site:
  cross-site` or `same-site` and a foreign `Origin` are refused with `403`
  ([Cross-Site Requests](../security/access-control.md#cross-site-requests)).
  `curl`, scripts and `nestlens-mcp` send neither header and pass.
- **Not recorded.** A plan's own statements — the transaction around it, the
  `EXPLAIN` — are NestLens's, and are kept out of the Queries tab, slow tags,
  alerting and N+1 detection. Where a driver reports them outside the call
  that sent them — Prisma 6's Rust engine, TypeORM on `mysql2` — they are
  recognised by their text for the second the plan takes, so an application
  statement with the same text at that moment (a `COMMIT`, a `ROLLBACK`) may be
  left out in their place.
- **Two at a time.** A third plan asked for while two are in flight is refused
  with `429`; each holds a connection of your pool for up to 5 seconds.
- **Only where the environment allows it.** On in `development`, `local` and
  `test`. Anywhere else — `production`, `staging` — the route answers `403`
  naming the environment, until `watchers.query.explain.allowedEnvironments`
  lists it. The environment is read from the variable
  `authorization.environmentVariable` names (`NODE_ENV` by default), the gate
  [request replay](../dashboard/request-replay.md#in-production) has: the
  dashboard can be allowed in production while what it runs there is not.
  `false` switches plans off everywhere; the startup line says
  `query plans on` where they are on.

  [`captureParameters`](#parameters) follows the default environments, not
  `explain.allowedEnvironments`: widening one does not widen the other. With
  plans allowed in production and parameters not recorded there, a statement
  whose literals were removed is refused with `literals-removed`, a statement
  with placeholders on MySQL, MariaDB and SQLite with `missing-parameters`, and
  Postgres plans only parameterised statements, generically. To plan with the
  values, record them there too:

  ```typescript
  NestLensModule.forRoot({
    authorization: { allowedEnvironments: ['production'], canAccess: isAdmin },
    watchers: {
      query: {
        explain: { allowedEnvironments: ['production'] },
        captureParameters: true, // plans need the values; the default leaves them out here
      },
    },
  })
  ```

A refusal is a `400` with `error.details.reason` — `not-select`, `writes`,
`several-statements`, `line-comment`, `executable-comment`,
`backslash-in-quotes`, `unterminated`, `mixed-placeholders`, `not-a-query`,
`masked-query`, `literals-removed`, `masked-parameters`, `missing-parameters`,
`parameters-mismatch`, `unreadable-parameters`, `unknown-connection`,
`several-prisma-clients`, `unsupported-database`, `unprepared-statement`,
`several-statements-allowed` — and its message says it in
a sentence. A database that does not answer with a plan is a `422`.

### Masked parameters

A plan depends on the values: an index that suits a rare email may not suit
a common status. A parameter masked when it was recorded is not guessed at.
Postgres 12 and later plan the statement without values, as the generic plan
it uses when it cannot see them — the statement is prepared and its `EXECUTE`
explained under `plan_cache_mode = force_generic_plan`, then deallocated — and
the answer says so (`generic: true` and a `note`). `EXPLAIN (GENERIC_PLAN)`
is not used: it cannot be sent prepared. On Prisma this is the Rust engine's
only, as above. Every other database is refused with
`masked-parameters`, naming the parameter. To plan it with its value, leave
that field out of the masking terms. A parameter recorded as an object — a
Buffer, a JSON column — cannot be sent back as it was, and is refused too.

### Per database

| Database | Through | Plan | Read-only | Time limit | Masked parameters | Measured |
|---|---|---|---|---|---|---|
| PostgreSQL | TypeORM `postgres`, Prisma `postgresql` | `EXPLAIN (FORMAT JSON)` | `BEGIN TRANSACTION READ ONLY` | `statement_timeout`, 5 s | generic plan from 12 | 14.17 and 17.6: TypeORM with `pg`; Prisma 6.19.3 (Rust engine) and 7.10.1 (`@prisma/adapter-pg`) on 17 |
| MySQL | TypeORM `mysql`, Prisma `mysql` | `EXPLAIN FORMAT=JSON` | `START TRANSACTION READ ONLY` (TypeORM) | 5 s, NestLens's side | refused | 8.4: TypeORM with `mysql2`. Prisma on MySQL against driver-shaped fakes only |
| MariaDB | TypeORM `mariadb` | `EXPLAIN FORMAT=JSON` | `START TRANSACTION READ ONLY` | 5 s, NestLens's side | refused | 11.4: TypeORM with `mysql2` |
| SQLite | TypeORM `sqlite`, `better-sqlite3`; Prisma `sqlite` | `EXPLAIN QUERY PLAN`, drawn as the sqlite3 shell draws it | not needed: it does not run the statement | 5 s, NestLens's side | refused | TypeORM with better-sqlite3; Prisma 6.19.3 (both engines) and 7.10.1 |
| SQL Server, Oracle, CockroachDB, others | — | refused, `unsupported-database` | | | | |
| MongoDB | the query watcher's MongoDB integration | refused, `unsupported-database`: a command has no SQL plan, and MongoDB's `explain` is not run | | | | |

A Prisma query names no client, so with more than one Prisma client recorded
a Prisma query is refused (`several-prisma-clients`); TypeORM queries name
their DataSource. Prisma 6.13 and earlier record operation names
(`User.findMany`), not SQL, and those have no plan.

### Filtering Noisy Queries

```typescript
NestLensModule.forRoot({
  watchers: {
    query: {
      ignorePatterns: [
        // Ignore PostgreSQL system queries
        /^SELECT.*FROM pg_/,
        /^SELECT.*information_schema/,

        // Ignore health check queries
        /^SELECT 1/,

        // Ignore migration queries
        /migrations/,
      ],
    },
  },
})
```

## Dashboard View

![Query Detail View](/img/screenshots/query_detail.png)

In the NestLens dashboard, query entries appear in the Queries tab showing:

- Timeline of all database queries
- Slow query indicators (red badge)
- Query execution time charts
- Most frequently executed queries
- Slowest queries
- Query details with parameters
- Correlation with HTTP requests
- The `N+1` tag on each run of an N+1, and an **N+1 Only** switch

### Filters Available

- **Slow Queries** (`slow`) - Over the watcher's `slowThreshold`
- **N+1** (`nPlusOne`) - The runs of a statement one request repeated
- **Sources** (`sources`) - `typeorm`, `prisma` or `mongodb`
- **Query Types** (`queryTypes`) - What the statement starts with
- **Duration** (`slower`) - Over 100ms to over 5s
- **Search** (`search`) - The query text and its parameters

Every filter and what it matches: [Filtering](../dashboard/filtering.md#query-filters).

## Performance Optimization

Use the Query Watcher to identify performance bottlenecks:

### 1. Find N+1 Query Problems

[N+1 detection](#n1-detection) names them on the request that ran them:

{/* snippet: skip */}

```typescript
// BAD: N+1 query problem — the request is tagged N+1, and so is each lookup
async getPostsWithAuthors() {
  const posts = await this.postRepository.find();
  // This causes N additional queries!
  for (const post of posts) {
    post.author = await this.userRepository.findOne(post.authorId);
  }
  return posts;
}

// GOOD: Single query with join
async getPostsWithAuthors() {
  return this.postRepository.find({
    relations: ['author'],
  });
}
```

### 2. Identify Missing Indexes

The dashboard shows which queries are consistently slow - these likely need indexes:

```sql
-- If this query is slow in the dashboard
SELECT * FROM users WHERE email = ?

-- Add an index
CREATE INDEX idx_users_email ON users(email);
```

### 3. Monitor Query Performance

Track query performance over time to catch regressions:

```typescript
// Set a strict threshold for your app
NestLensModule.forRoot({
  watchers: {
    query: {
      slowThreshold: 10, // Very strict - anything over 10ms is flagged
    },
  },
})
```

## TypeORM Multiple Connections

When using multiple TypeORM connections, queries are tagged with the connection name:

{/* snippet: skip */}

```typescript
// app.module.ts
TypeOrmModule.forRoot({
  name: 'default',
  // ... config
}),
TypeOrmModule.forRoot({
  name: 'logging',
  // ... config
}),

// Queries will show connection: 'default' or connection: 'logging'
```

## Prisma Query Format

On Prisma 6.14 and later a query is recorded as the SQL Prisma ran, with its
parameters. On Prisma 6.13 and earlier it is recorded as an operation name:

{/* snippet: skip */}

```typescript
// Raw SQL has no model
await prisma.$queryRaw`SELECT * FROM users WHERE email = ${email}`
// Captured as: "unknown.queryRaw"

// Prisma operations
await prisma.user.findMany({ where: { active: true } })
// Captured as: "User.findMany"

await prisma.user.create({ data: { name: 'John' } })
// Captured as: "User.create"
```

## Related Watchers

- [Request Watcher](./request) - See which requests triggered queries
- [Model Watcher](./model) - Track ORM model operations with more detail
- [Exception Watcher](./exception) - Catch query-related errors
