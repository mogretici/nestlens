---
sidebar_position: 4
---

# Upgrading

What changes between releases and what you have to do about it.

NestLens is pre-1.0, so a minor version may carry a breaking change
([SemVer §4](https://semver.org/#spec-item-4)). Every one of them is listed here
with the exact edit it requires.

From `1.0` that stops: breaking changes will arrive only in a major release,
after a deprecation that lasts at least two minors. See
[versioning and support](./versioning-and-support.md) for what is covered and
for how long.

## Coming from any `0.x` to `1.0`

`1.0` will be the latest `0.x` with a promise attached. Take the sections below
from the version you are on; they are cumulative, and the ones that need an
edit are `0.17.0` (`storage.redis.maxEntries`), `0.8.0` (configuration keys,
entry points) and `0.6.0` (the `path` option). `0.18.0` asks for nothing in the
code, but for Node 22.13 or later, `0.19.0` only changes how the MCP server
is started, and `0.21.2` asks for one only where `captureHeaders: false` was
keeping the Host out.

The quickest way to find out where you stand is to install and compile: every
removed configuration key is a TypeScript error. At runtime a removed key is
ignored, so a configuration written in JavaScript has to be checked against the
sections below.

## 0.21.3 → 0.21.4

Nothing to edit. More is masked if you set header terms:

1. **A `user-agent` header term masks `userAgent`** on request and GraphQL
   entries, as `host` has masked `hostname` since 0.21.2. It masked only the
   header, and the same value was stored in the clear beside it.
2. **A header term covering the name `x-forwarded-for` masks `ip`** on
   request and GraphQL entries — `x-forwarded-for` itself, and a broader one
   such as `forwarded` — on every entry, whether the address came from that
   header or from the socket. It is the only header the address is read from.
   A masked `ip` matches no `ips` filter, and the IP column shows the mask.

Both apply to a `security.dataMasking.sensitiveHeaders` term, to a
`sensitiveParams` term covering the header's name, and on GraphQL entries to
`watchers.graphql.sensitiveHeaders`. Entries recorded before the upgrade keep
what they stored. See
[Client address and user agent](../watchers/request.md#client-address-and-user-agent).

## 0.21.1 → 0.21.2

One edit, if you used `watchers.request.captureHeaders: false` to keep the
Host out of storage: add `host` to `security.dataMasking.sensitiveHeaders`.
Every request entry now records its Host as `hostname`, whatever
`captureHeaders` says, and that term masks the header and `hostname` both.

What is recorded changes in these places:

1. **`watchers.request.captureHeaders: false` now keeps the headers out.** It
   was ignored: every request's headers were recorded. A request recorded
   with it off has no `headers`.
2. **Every request records its Host as `hostname`**, with the port, so the
   hostname filter and replay work without the headers.
3. **An HTTP exception's `request.body` follows the request watcher**: kept
   out with `watchers.request.captureBody: false` and bounded by
   `maxBodySize`. It was recorded whole whatever those said.
4. **A body or an answer of `false`, `0` or `''` is recorded** on a request,
   where it used to be dropped. A handler's answer reaches it on either
   platform; a body does only where the platform's parser accepts one:
   Express's `express.json()` refuses a bare JSON `0` or `false` with a 400,
   while Fastify's parser takes it.
5. **`watchers.message.captureData: false` now keeps the data out of the
   exception a failed handler records too**, under `origin.data`, which kept
   it when the exception reached NestLens's filter first.
6. **`watchers.graphql.captureResponse: true` now records the response on
   Mercurius**, which ignored it. On either server, a failed operation's
   `data: null` is recorded as `null`.
7. **A GraphQL subscription's `variables` are bounded by `maxVariablesSize`**,
   as an operation's are: larger ones are recorded as
   `{ _truncated: true, _size }`.

An entry now lists each field a capture option kept out under
`payload.notCaptured`, with the option:
`{ field: 'responseData', option: 'watchers.graphql.captureResponse' }`. The
dashboard says *Not captured — captureResponse is off for the GraphQL watcher*
where it used to show an empty `{}`, and *Not recorded* for a field an entry
lacks for another reason, entries from earlier versions included.

## 0.21.0 → 0.21.1

Check these, in this order:

1. **Query parameters are no longer recorded outside `development`, `local`
   and `test`.** If you read them on staging or production, set
   `watchers.query.captureParameters: true` there. An unset `NODE_ENV` (or
   whichever variable `authorization.environmentVariable` names) counts as
   `development` and records them: set `NODE_ENV=production` or
   `captureParameters: false` on a deployment that leaves it unset. Query plans
   in an environment you opened them to with `explain.allowedEnvironments`
   need `captureParameters: true` there as well to be planned with values.
2. Where they are recorded, a parameter bound to a column a masking term covers
   reads `***REDACTED***`; so does every parameter no column is read beside in
   a statement that mentions such a name, and every parameter of a statement
   whose table — the name after `FROM`, `JOIN`, `INTO` or `UPDATE` — a term
   covers (`password_resets`, `api_keys`, `user_secrets`). A query plan of a
   statement with such a value is refused on MySQL, MariaDB and SQLite, as for
   any masked parameter.
3. Where query parameters are not recorded, a statement's inlined literals
   read `?` and every comment `/* ? */` (the entry says `literalsRemoved: true`,
   the dashboard says *Values removed*, and a plan of it is refused), and a
   failed query's error loses the value it quotes in the
   [formats listed](../watchers/query.md#where-parameters-are-not-recorded) —
   MySQL's and MariaDB's, Postgres's, SQL Server's duplicate key and MongoDB's
   `E11000 … dup key: { … }` — in the query's entry and in every field of
   another entry that carries an error as text: every log line's message and
   stack (the line Nest's ExceptionsHandler logs among them), an exception's
   message and stack and its cause's, the failed request's
   `responseBody.error`, a GraphQL operation's errors and their `extensions`,
   a batch's `errors`, a job's or schedule's `error`. There, and in a thrown
   plain object's JSON before it is cut to 500 characters, a statement field
   (TypeORM's `query`, mysql2's `sql`, pg's `internalQuery` and `where`) reads
   with `?` and a bound-values field (TypeORM's `parameters`, Knex's
   `bindings`) reads `***REDACTED***` — only in a text that is a database's
   error (`QueryFailedError`, `driverError`, `sqlMessage`, `sqlState`,
   `errno`, an `ER_…` or SQLSTATE `code`, Prisma's header, or one of those
   driver messages), so an application's own `query` or `where` field is
   kept. Only those formats are read, and an ordinary
   line is stored as it was: `value "…"`, `column "…"` and `Key (…)=(…)` count
   only with the text Postgres follows them with, so `Feature flag value
   "checkout_v2" is now enabled` keeps its value. A log's `metadata` is left
   to masking by name. A Prisma error there keeps its header and the line that
   says what failed, and loses the call it printed between them, argument
   values and all. A search or alert matching the value in those finds it only
   in older entries. On SQLite drivers other than better-sqlite3, a
   double-quoted name reads `?` too.
4. **Production is read from `authorization.environmentVariable` by
   `stackTraceSanitization: 'partial'` and by NestLens's own API**, as it
   already was by the dashboard's gate, query plans and replay. If you set that
   option to a variable other than `NODE_ENV`, stacks are trimmed where it reads
   `production`, whatever `NODE_ENV` says.
5. A command entry has no `metadata` with `capturePayload: false` or
   `maxPayloadSize: 0`, and no `result` with `capturePayload: false` unless
   `captureResult: true` is set.
6. On Redis, check the eviction policy NestLens now warns about at startup.
   The first start does not wait for anything new: a repair runs in the
   background afterwards and lets go of every id of an entry that is already
   gone.
7. Under `preset: 'failures-only'`, an exception answered below 500 is no
   longer kept. If you read them, write the preset's settings out with a filter
   that keeps every exception. A `sampling.rate` of your own beside the preset
   now keeps the requests it picks, whole, so expect more entries than on
   0.21.0.
8. A `'failures'` webhook pages once for a failed request, whichever of its
   entries arrives first, and not for an exception answered below 500 — an
   HTTP 4xx or a resolver's `UnauthorizedException`. A list of types, such as
   `events: ['exception']`, pages as before.
9. A field named `cookie` — or `sessionCookie`, `cookie_value` — reads
   `***REDACTED***` in bodies, query strings, variables and payloads, not only
   in headers.

### Query parameters are recorded only in development, local and test, by default

The values a statement ran with — an email in a lookup, a password hash in an
`INSERT` — were stored as they were sent, in every environment, and no masking
term could reach them because parameters have no names. They are now recorded
by default only in `development`, `local` and `test`, read from
`authorization.environmentVariable`; the statement itself is recorded
everywhere, with its placeholders. A MongoDB command's document, which holds
its values, follows the same setting. This is the default of OpenTelemetry's
database conventions, where parameter values are opt-in.

```typescript
NestLensModule.forRoot({
  watchers: {
    query: { captureParameters: true }, // record them in this environment too
  },
});
```

The default list is the one query plans start from, but the two settings are
apart: `explain.allowedEnvironments: ['production']` opens plans in production
and leaves parameters out there. Without them, a plan of a statement with
placeholders on MySQL, MariaDB or SQLite is refused with `missing-parameters`,
Postgres 12 and later plan it generically, and a statement whose literals were
removed is refused with `literals-removed`.

Where they are recorded, a value bound to a column that a body or query masking
term covers is masked: with the built-in terms a `password` or `token` column,
and whatever `security.dataMasking.sensitiveParams` adds. A value no column is
read beside — `crypt($1, …)`, `lower(password) = $1`, `data->>'password' = $1`
— is masked whenever the statement mentions such a name, as is every value of a
statement NestLens cannot read that does. A secret kept under a harmless column
name in a sensitive table is masked too: every value of a statement whose table
a term covers — `"password_resets"."code" = $1`, `INSERT INTO "user_secrets"
("kind", "value")` — whatever its column is called. See
[Query Watcher: parameters](../watchers/query.md#parameters) and
[Data Masking: query parameters](../security/data-masking.md#query-parameters).

### No value in a query's statement or error where parameters are left out

Turning parameters off left two ways for a value in: a literal written into
the SQL (a raw query, an ORM's inlined `LIMIT`), and the value a failure
quotes (`Duplicate entry 'ada@example.com' for key …`). Where parameters are
not recorded, the statement's literals and the contents of its comments are
now replaced with `?`, as OpenTelemetry sanitises `db.query.text`, read in the
connection's dialect, and the error line keeps the key and column names and
loses the values. A statement TypeORM or Prisma parameterised is unchanged
but for inlined numbers. Development keeps both as
they ran. A query's page on the dashboard says *Values removed — parameters
are not recorded in this environment* when its literals were replaced, and
turns **Explain** off with the reason. See
[Where parameters are not recorded](../watchers/query.md#where-parameters-are-not-recorded).

The collector reads the same formats wherever else the error lands — every
log line, an exception's message and stack, a failed request's error body, a
GraphQL operation's errors and their extensions, a batch's errors — along
with the fields an ORM's or a driver's error prints there (TypeORM's `query`
and `parameters`, mysql2's `sql`, pg's `detail`, `where` and
`internalQuery`) where the text is a database's error, and reads nothing else
there: an application's
own line that happens to say `value "dark"`, `column "status"` or `Key
(en)=(Welcome)` is stored as it was, because those three are taken out only
with the text Postgres follows them with. A value that holds a newline is
taken out to the line where it closes. What a log carries in its `metadata`
is masked by name, as any other field is.

### Production is read from one variable everywhere

`stackTraceSanitization: 'partial'` decided production from `NODE_ENV` alone,
and so did NestLens's own API, which answers a failure of its own with the
error's message and stack outside production. The dashboard's gate, query
parameters, query plans and request replay read the variable
`authorization.environmentVariable` names. Both now read it too.

On a deployment that sets `environmentVariable: 'APP_ENV'`, with
`APP_ENV=production` and `NODE_ENV` left at its build's value, every stored
stack kept its absolute paths, and a 500 from NestLens's API sent its stack to
whoever the dashboard let in; both are now treated as production. One with
`NODE_ENV=production` and `APP_ENV=staging` now keeps its stacks whole. See
[Stack Traces](../security/data-masking.md#stack-traces).

### An exception's cause has its stack sanitised, and shown

The stack of the exception an entry replaced — its `cause` — was stored whole
whatever `security.stackTraceSanitization` said: with `full` the exception kept
no trace and its cause its whole one, and with `partial` in production the
cause kept every absolute path. It is now sanitised as the exception's own is,
and the detail page shows it under **Cause Stack Trace**. Entries stored before
0.21.1 keep what they stored; prune them if a trace there should not be read.

### A command's metadata follows its payload

`timestamp`, `userId`, `correlationId` and `version` are read out of the
message, so they are now recorded only when the message is: not with
`capturePayload: false`, and not with `maxPayloadSize: 0`. They were stored
either way, which put the user a command named on every entry of a deployment
that had turned the payload off.

What the handler returned is the application's content too, and a handler
that returns the id it acted on put it in `result`. `captureResult` now
defaults to `capturePayload`'s value: with `capturePayload: false` the result
is left out as well, and `captureResult: true` keeps it. `maxPayloadSize: 0`
records the result's size only, as it did.

### Redis: evicted entries, and the eviction policy

Under `maxmemory-policy allkeys-lru` (or any `allkeys-*`) a full instance
evicts NestLens's entries, and each eviction left the entry's id counted for
good: `/api/stats` and the badges climbed past `maxEntries` and never came
back, and its id stayed in its request's, family's and tags' sets too —
those are written on every entry, so they are never what LRU takes, and they
grew with every eviction: a 128 MB staging database held 4,383 keys in about
118 MB. 0.21.1 records what each entry is filed under in `entries:refs`, takes
an evicted entry's id out of every structure the next time the ceiling or
pruning reaches it, and lets go of every id an earlier version left behind —
no action needed. It warns at startup when the server evicts keys without an
expiry.

**At the first start** `initialize()` returns as quickly as before, and the
repair runs afterwards, in the background, while the application is served: it
reads the entries five hundred at a time, writing each one's references and
deleting the ones whose hash is gone, then sweeps the request, family and tag
sets a SCAN page at a time. Measured on loopback with 100,000 entries (166,745
keys, a third evicted): `initialize()` 3 ms — it was 15.4 s with the repair
inside it — and the repair 7 to 10 s after it; with a tenth evicted (213,411
keys) 4.7 s. A managed Redis farther away takes longer. Until it finishes,
counts still include the evicted entries; lists and pages already skip them. Its progress is kept in `{prefix}repair`, so a restart
carries on where the last one stopped, and it stops between steps when the
application closes or the store is cleared. Once done, it never runs again
for that store.

`entries:refs` costs about 140 to 240 bytes per entry — measured 194 and 238
bytes with a request, a family and two tags — and more with more tags. Allow
for it when sizing `maxEntries` against `maxmemory`.

If you see the warning, give NestLens an instance with `noeviction` or a
`volatile-*` policy, or lower `storage.maxEntries` to fit `maxmemory`: a
database number of its own does not help, as memory is the instance's. See
[Memory, and the eviction policy](../configuration/storage.md#memory-and-the-eviction-policy).

### `cookie` is a body and query term

`cookie` was masked as a header and nowhere else, so a session cookie an
application put into a body, a GraphQL variable or a job's data was stored
readable beside the header that masked it. It is now one of the default body
and query terms. A descriptive name stays readable (`cookiePolicy`,
`cookie_expires`); a `replace` list masks only what it names, as before.

### A failed request pages once, and a 4xx does not page

On 0.21.0 a `'failures'` webhook sent two alerts for one HTTP 5xx — the
request entry and the exception entry — and sent one for a
`BadRequestException`, because every exception entry counted as a failure. An
application with its own catch-all exception filter saw both start with 0.21.0,
which records the exception past that filter; one without saw both on 0.20.3
as well.

An HTTP exception entry now carries `status`, the status its request was
answered with, and `'failures'` reads it: below 500 is not a failure. A failed
request and its exception are one failure, and the webhook sends whichever
arrives first — usually the exception, with its message. What the client was
answered decides: an error your own filter answers with a 404, such as a
missing record, does not page, and neither does one a catch-all filter turns
into a 422, though both are still recorded. A list of types is unchanged:
`events: ['exception']` still pages for every exception. See
[Choosing what to alert on](../configuration/alerting.md#choosing-what-to-alert-on).

An HTTP exception the request watcher saw is now written once the answer is
out, rather than as the filter is handed it, so that it carries that status.

A GraphQL resolver's exception carries `status` too: what its error stands
for, read the way 0.21.0 reads a failed subscription's — `extensions.http.status`,
an `HttpException`'s status, Apollo's `extensions.code`, else 500. Under
`'failures'` an `UnauthorizedException`, `ForbiddenException`,
`NotFoundException` or `BAD_USER_INPUT` in a resolver no longer pages, and a
`TypeError` still does. One request pages once however many of its resolvers
fail; on 0.21.0 each distinct error paged, so an operation two of whose fields
failed paged twice. A `filter` that dropped 4xx resolver exceptions to keep
them off the pager can go; the Exceptions page still lists them.

Error log lines are paired too. With an application logger NestLens records —
pino, winston, nestjs-pino, any logger object rather than `logger: false` —
Nest's `ExceptionsHandler` logs every 5xx it answers at `error`, and so does a
catch-all filter that logs, under the request's id; that line paged a second
time, as *New log entry*. An `error` or `fatal` line logged by a request is now
part of that request's one failure. Whichever of a request's entries arrives
first is the page — often that line, since the exception is written once the
answer is out — so each now says what failed: a log line gives its level,
context and first line (`Error: <message>` for Nest's), a request its method,
path and status, an operation its name, status and first error. A message adds
at most 500 characters to a page. A request that answered fine but logged an
error still pages once; a line logged outside any request pages as before.

### `failures-only` keeps the exceptions a failures webhook pages for

The preset kept every exception entry. It now keeps one by the rule a
`'failures'` webhook pages by, shared in the code so the two cannot drift:
when the request it ended was answered 5xx, when a GraphQL resolver's error
stands for a 5xx, and always outside a request. You stop seeing, on the
Exceptions page and in `/api/stats`, a `BadRequestException`, a failed
validation, a resolver's `UnauthorizedException`, `ForbiddenException` or
`NotFoundException`, and the exception of a handler your own catch-all
answered below 500. That last request is still kept, with `failed: true` and
the error's name and message.

A filter of your own under the preset narrows what it keeps and cannot bring
these back. To keep them, write the preset's settings out instead of naming it,
with `exception` kept whatever its status — see
[the production stance](../advanced/performance.md#the-production-stance-in-one-setting).

### A rate beside `failures-only` keeps what it picks

`preset: 'failures-only'` with `sampling: { rate: 0.05 }` kept the failures
and no request that worked: the preset's filter dropped every success,
including the ones the rate had picked. The rate now keeps what it picks — one
request in twenty, whole — and the failures on top. Without a rate of your own
the preset records what it did. A `filter` of your own under the preset is now
awaited when it answers with a promise; compared with `false` unawaited, a
promise kept every entry.

An entry no request owns — a job, a schedule — of a type `sampling.always` does
not name was asked the rate twice, once by the sampler and once by the preset's
filter, and kept at its square: with `rate: 0.05` and `always: ['exception']`,
one completed job in four hundred. It is asked once, and kept at the rate.

### A request whose caller left is recorded when it fails

A request whose caller gave up before its handler threw was held about five
seconds before it was recorded: the connection had closed before the watcher
began waiting for the answer. It is recorded at once, with the status the
exception carries, or 500.

### Fixed

- The exception watcher's status counts an application's request-scoped
  `APP_FILTER` as tried ahead of NestLens's filter, as Nest tries it; with
  such a catch-all it reported *Installed as a global exception filter* with
  nothing ahead, and `recording` with the request watcher off, while nothing
  reached it.
- A tag holding a line break is stored whole in a Redis entry's reference, so
  its index lets go of the entry when it is evicted.
- A second `initialize()` of a Redis storage waits for the first instead of
  opening a second connection that kept the process from exiting, and
  `clear()` stops the background repair before deleting, so a cleared store
  is empty.

## 0.20.3 → 0.21.0

Most applications need nothing. Check these, in this order:

1. **The dashboard answers `403` under a name that is not a loopback name**, on
   a loopback connection: an `/etc/hosts` name, or a reverse proxy on the same
   machine that forwards the public `Host`. List it in
   `authorization.allowedHosts`.
2. `watchers.graphql.sensitiveHeaders: { replace: [...] }` is a TypeScript
   error: narrow headers with `security.dataMasking.sensitiveHeaders` instead.
3. A masking term no longer hides a name whose tail only describes the value
   (`tokenCount`, `passwordPolicy`); if you relied on it, write the name out.
4. A search, alert or script looking for `***`, `********` or `***MASKED***`
   finds only older entries: a masked value now reads `***REDACTED***`, or your
   `maskReplacement`.
5. Two NestLens applications in one process both record every outgoing call:
   set `diagnosticsChannels: false` in all but one.

### A loopback connection is answered only under a loopback host name

A web page can rebind its own domain to `127.0.0.1` and then talk to a
developer's NestLens as its own origin: same-origin to the browser, and a
loopback client to `allowedIps`. Over a connection that arrived on a loopback
address, NestLens now answers only a `Host` of `localhost`, any `*.localhost`,
`127.x.x.x` or `[::1]`, or a name listed in the new
`authorization.allowedHosts`. Any other name gets
`403 Access denied under this host name`, on every NestLens route — the API,
the live stream and the dashboard — mounted on your application or on a
listener of its own, on Express and on Fastify.

A connection on any other address, such as a server reached by its real
hostname, is not checked, so a deployed dashboard is answered as before. What
needs a line is a name served over loopback: one `/etc/hosts` maps to
`127.0.0.1`, or a reverse proxy on the same machine that forwards the public
`Host`:

```typescript
NestLensModule.forRoot({
  authorization: {
    allowedHosts: ['dev.myapp.test', 'monitoring.example.com'],
  },
});
```

Names are compared without case or port, exactly, with no wildcards. See
[DNS Rebinding](../security/access-control.md#dns-rebinding).

### N+1 queries

The query watcher finds N+1s — one statement a request ran
over and over — and says so; see
[N+1 detection](../watchers/query.md#n1-detection).

What you will see:

- Requests and queries tagged `N+1`. A request lists what it repeated under
  `payload.nPlusOne`, and its page opens with a callout. `N+1` was already the
  tag of a GraphQL operation with resolver warnings, so a monitored `N+1` tag
  now keeps these requests and queries from pruning as well.
- `nPlusOne` on `GET requests`, `GET queries` and `GET entries/cursor`, and an
  **N+1 Only** switch on the Requests and Queries pages.
- MongoDB commands counted the same way, by their recorded shape, on drivers
  that tie a command to its request (6 and 7).
- On Prisma 6's Rust query engine, a warning at startup: its queries arrive
  outside the request that ran them, which is why a request's page never listed
  them, and N+1 detection cannot count them. Prisma 7, or Prisma 6 with
  `engineType = "client"` and a driver adapter, keeps them together — see
  [Prisma: requests and N+1 detection](../integrations/prisma.md#requests-and-n1-detection).

The defaults are Sentry's: five runs taking 50 ms in all. On a local database,
where a query takes under a millisecond, `minTotalDuration: 0` reports every
statement repeated five times; `nPlusOne: false` turns it off:

```typescript
NestLensModule.forRoot({
  watchers: { query: { nPlusOne: { minTotalDuration: 0 } } },
})
```

### Query plans

A recorded SELECT's plan is one click away on its detail page, and one call
away as `GET queries/:id/explain` and the MCP tool `explain_query`; see
[Query plans](../watchers/query.md#query-plans-explain). It sends `EXPLAIN`,
never `EXPLAIN ANALYZE`, to the connection that ran the query.

It takes the cross-site checks the routes that change something take, and
plans two at a time (a third gets `429`).

On in `development`, `local` and `test`, and gated like request replay
everywhere else: in `production` or `staging` it answers `403` until the
environment is listed. `false` switches it off everywhere. From 0.21.1 a plan
with values also needs `captureParameters` there, which does not follow
`explain.allowedEnvironments`
([Query plans](../watchers/query.md#query-plans-explain)):

```typescript
NestLensModule.forRoot({
  watchers: {
    query: { explain: { allowedEnvironments: ['production'] }, captureParameters: true },
  },
})
```

### Queries and events on the Commands page

With `watchers.command` on, the watcher finds the `CommandBus`, `QueryBus` and
`EventBus` of `@nestjs/cqrs` itself and records all three. Queries and events
are `command` entries, told apart by `payload.kind` (`command`, `query` or
`event`), and the Commands page has a **Kind** filter; `GET entries/cursor`
takes `commandKinds`. Entries recorded before have no `kind`: they are
commands, and the filter counts them as such.

`{ provide: NESTLENS_COMMAND_BUS, useExisting: CommandBus }` is no longer
needed. Left in, it records nothing twice. To keep the Commands page to
commands, filter by kind in the dashboard, or drop the others with `filter`:

```typescript
filter: (entry) => entry.type !== 'command' || (entry.payload.kind ?? 'command') === 'command',
```

See [the Command Watcher](../watchers/command.md).

### One entry per command and query, recorded when it settles

A command or a query was two entries: one `executing` before it ran, never
updated, and one `completed` or `failed` after. It is now one, recorded when it
settles, with its final status and duration — half the entries on a busy
QueryBus. A command that never returns is not on the page until it does. A
`filter` or a query that looked for `status: 'executing'` finds none from now
on; entries stored before keep theirs.

A handler that throws or rejects with something that is not an `Error` —
`undefined`, `null`, `0`, `''`, `false` — is recorded `failed`. It was
`completed`. The watchers that record through the same method wrapper —
cache, gate, batch, dump, notification, Redis, and mail and
view where the call returns or throws rather than calling back — record such a
call as a failure too.

### The Commands status filter offers what is recorded

A command is recorded once, when it settles, so its status is `completed` or
`failed`; the filter offers those two. `executing`, `cancelled`, `timeout` and
`running` are gone from it: the first was written only before 0.21.0, the
others never. An `executing` entry from before the upgrade is still listed, and
its badge still links.

### Entries carry the OpenTelemetry trace

If `@opentelemetry/api` is installed, an entry recorded inside a span now has
`payload.traceId`, `payload.spanId` and `payload.traceSampled`. Its page shows
the ids and the other entries of the same trace, and `GET entries/cursor` takes
`traceId`. Add `openTelemetry.traceUrl` to link each entry to its trace in
your backend:

```typescript
NestLensModule.forRoot({
  openTelemetry: { traceUrl: 'https://grafana.example.com/explore?traceId={traceId}' },
})
```

`openTelemetry: false` turns it off. A `filter` or `filterBatch` that compares
whole payloads now sees the three fields as well. See
[OpenTelemetry](../integrations/opentelemetry.md).

### Outgoing calls the HTTP client tab did not show before

With `watchers.httpClient` on, the tab records every outgoing `fetch`,
`http.request` and `https.request` call, with no client handed over. The watcher subscribes to Node's diagnostics channels, so the calls an SDK
makes — openai-node through `fetch`, firebase-admin through `node:http`,
google-auth-library through gaxios — are recorded, each on the page of the
request that made it. It reports `recording` as soon as it is on; the startup
warning no longer names it for a missing `NESTLENS_HTTP_CLIENT`.

An axios instance you handed over is recorded as before, once, through its
interceptors. A call made in the same process to your own application — a
test client, a service calling a route of its own — is an outgoing call too,
and is now listed; leave a host out with `ignoreHosts`. To record only the
instance you hand over, as before, set `diagnosticsChannels: false`:

```typescript
watchers: {
  httpClient: { enabled: true, diagnosticsChannels: false },
}
```

What is captured on each Node version, and why bodies need Node 24 for
`fetch`, is on [the watcher's page](../watchers/http-client.md#zero-config-capture-through-diagnostics-channels).

### An outgoing call over a kept-alive connection carries its caller's trace

`fetch` reuses a pooled connection, and undici publishes the end of a response
from the async context of the call that opened it. So a later call on the same
connection was recorded under that first call's trace, span and request. The
context is now taken when a call starts: each call carries its own caller's
trace id, span id and request id. Entries already stored keep what they were
stored with.

### OpenTelemetry's own exports leave the HTTP client tab

With `@opentelemetry/api` installed and `openTelemetry` left on, a call made
while tracing is suppressed in the context is not recorded. That is how the
SDK exports, so the OTLP/HTTP exporter sending its spans and metrics no longer
fills the tab. To record those calls anyway, set `openTelemetry: false`. An
agent that sends over `fetch` or `node:http` from outside the SDK is recorded
like any call: list its host in `ignoreHosts`. See
[An exporter's own calls](../integrations/opentelemetry.md#an-exporters-own-calls).

### An axios body sent as JSON is masked

axios hands its interceptors the request body already serialised, so an axios
POST of `{ password }` was stored as the string `'{"password":"…"}'`, past
`sensitiveRequestParams` and past `security.dataMasking`. A JSON or form body
that arrives as a string is now read into its fields and masked; other text is
kept as it came. Entries already stored are not rewritten.

### The application's own logger is recorded, and keeps printing

`watchers.log` is on by default, and until now it recorded only through
`NestLensLogger`, which would have replaced pino, winston or any logger the
application installed. NestLens now wraps the logger installed with
`app.useLogger()` or the `logger` option when the application initialises:
every line still reaches it unchanged, and is recorded too. An application on
such a logger that saw `watchers.log` in the startup warning starts recording
its logs after upgrading; `watchers: { log: false }` keeps the old behaviour.
`wrap()` covers a logger installed after the application initialised — a
standalone application context's — and `pinoHooks()` and `winstonTransport()`
the lines logged on pino or winston directly; see
[Keep Your Own Logger](../watchers/log.md#keep-your-own-logger).

Nest's own console logger, `@nestjs/testing`'s and `logger: false` are not
wrapped, so an application on them, and every test suite, records as before.

### pino's fields are recorded as pino wrote them

`pinoHooks()` recorded a line's merging object as it was logged, before pino's
`redact` and `serializers` ran, so a path your application redacts was stored
in full. It now also returns a `streamWrite`, and records the fields from the
line pino wrote: a redacted path reads `[Redacted]`, or is absent with
`remove: true`, and a serializer's output is what is stored. Pass the whole
object `pinoHooks()` returns. A `streamWrite` of your own goes in as
`pinoHooks({ streamWrite })`. A stack is recorded from pino's default
`errorKey`, `err`. See
[Lines Logged on pino Directly](../watchers/log.md#lines-logged-on-pino-directly).

### A log line is recorded whatever its context is called

Lines whose context contained `NestLens` or `Collector` were dropped, so an
application's own `MetricsCollector` or `CollectorService` lines were lost.
They are recorded now. NestLens's own lines are still left out, by the call
they come through rather than by name. To leave out a context of yours, return
`false` for it from the top-level `filter`:

```typescript
NestLensModule.forRoot({
  filter: (entry) =>
    !(entry.type === 'log' && entry.payload.context === 'MetricsCollector'),
});
```

### `fatal` is a level of its own

NestJS 10 added `Logger.fatal()`. `NestLensLogger` printed it and recorded
nothing; it is now recorded as `level: 'fatal'`, as are pino's `fatal` and
winston's `crit` and above. It counts as a failure for `alerting` and carries
the `ERROR` tag, as `error` does. A `filter` callback or a query that reads
`payload.level` may now see `'fatal'`, and `minLevel` accepts it.

### `NestLensLogger.fatal()` works on NestJS 9

NestJS 9's console logger has no `fatal`, so calling `NestLensLogger.fatal()`
directly threw a `TypeError` there. It now prints the line as an error, shown
or hidden by the `error` level, and records it as `fatal`.

### `NestLensLogger` records what it prints

A level switched off with `app.useLogger(['warn', 'error'])`, the `logger`
option or `setLogLevels` was not printed, and was recorded anyway. It is
recorded only when it is printed now; `minLevel` still narrows that.
NestLens's own lines — the pruning service starting, a storage write failing —
were recorded through `NestLensLogger` when their context did not name
NestLens. They are printed and not recorded.

### Two NestLens applications in one process

Nest's `Logger` is process-wide, and the first NestLens to start wraps it. A
second used to leave it alone and record nothing once the first closed. It now
reports its log watcher `waiting` while the first holds the logger, and takes
it over when the first closes and hands it back.

Node's diagnostics channels are process-wide too, so each of the two records
every outgoing call made in the process, its own and the other's. Set
`watchers.httpClient.diagnosticsChannels: false` in all but one of them. See
[Two applications in one process](../watchers/http-client.md#two-applications-in-one-process).

### Microservice messages and WebSocket gateways

[`watchers.message`](../watchers/message.md) records what a `@MessagePattern`
or `@EventPattern` handler receives, on every transport and whether the
microservice is hybrid or standalone; [`watchers.websocket`](../watchers/websocket.md)
records what a gateway's `@SubscribeMessage` handler receives, on Socket.IO and
`ws`. Each gets a dashboard page, filters and its `requestId`, so what its
handler did is listed beside it.

### An exception in a microservice is answered as Nest answers it

An application connected with `inheritAppConfig: true`, or a standalone
microservice, hands its exceptions to NestLens's global filter. The filter used
to rethrow them, and a microservice does not read that as an answer: an
`RpcException` meant for the caller arrived as `Internal server error` on
NestJS 12, and as the thrown value on NestJS 9. It now records the exception
and answers with Nest's own reply, so the caller receives what it receives
without NestLens. `context` on an exception entry is `RPC` or `WebSocket` for
these, with an `origin` naming the message or event.

### An error's class name, when it never set its own

An exception whose class extends `Error` without setting `name` —
`RpcException`, `WsException`, `class OutOfStock extends Error {}` — was
recorded as `Error`. It is recorded under its class name now, so the
Exceptions page groups each class apart and `ignoreExceptions` matches it by
that name: `ignoreExceptions: ['OutOfStock']` now ignores it, and `['Error']`
no longer does.

### MongoDB clients are found, and one that cannot be recorded is named

At bootstrap the query watcher now looks for Mongoose connections and
`MongoClient`s among the providers as well, and records the commands of each
client created with `monitorCommands: true` — see
[MongoDB Integration](../integrations/mongodb.md). An application whose only
database is MongoDB used to see `watchers.query` in the startup warning as
*No TypeORM DataSource or Prisma client was found*; it now sees that its client
was created without `monitorCommands`, with the option to pass. Add it to
record the commands, or switch the watcher off with `watchers: { query: false }`.

### `/api/stats` names every entry type

`byType` in `GET …/api/stats` and `GET …/api/storage/stats` counted only the types
a store held, so a type with no entries — every request pruned, a
`failures-only` preset that kept none, a fresh store — had no key at all, and
`byType.request` read `undefined`. Every backend, memory, SQLite and Redis,
now answers with all of them, and `0` where there are none. A script that
treated a missing key as "not counted" sees `0` instead.

### A request whose handler threw keeps the status it answered with

A request entry recorded on a thrown exception took the thrown value's status
(`error.status`, or 500), because the request watcher sees the exception before
any filter does. An application's own catch-all filter that answered 422 had
the request stored as 500. The entry now has the status the response went out
with, and `failed: true` when the handler threw anything but an `HttpException`
below 500 — an error that only carries a 4xx `status`, such as an `AxiosError`
for an upstream's 404, is not the handler's answer and counts. `failures-only` keeps such a request whatever status your filter
chose, and the entry is tagged `ERROR`. A `filter` that read `statusCode` on a
failed request now reads what was answered.

### A subscription refused mid-stream is a 4xx, not a 500

A GraphQL subscription that failed after it started was always recorded with
`statusCode: 500`. It now takes the status its error carries —
`extensions.http.status`, an `HttpException`'s status, or Apollo's
`extensions.code` (`FORBIDDEN` is 403) — and 500 only when the error says
nothing, so `failures-only` and the failures webhook no longer count a refusal
as a server failure.

### A masking term leaves a name readable when its tail only describes the value

A term in `security.dataMasking`, in the HTTP client watcher's
`sensitiveRequestParams` and `sensitiveResponseParams`, and in the GraphQL
watcher's `sensitiveVariables` now answers by one rule: it masks a name that
contains it, unless what follows the term is one of a short list of tails that
describe the value — a count, a length, a limit, a threshold, an expiry, a
type, a policy, separators. A term under four letters counts only where it
ends a word. See
[How a Field Name Is Matched](../security/data-masking.md#how-a-field-name-is-matched).

The collector and the HTTP client watcher matched by substring, so the default
`token` masked Typesense's `token_separators` in every search an application
sent and every response that echoed it back.

**Stop being masked**, in the collector and the HTTP client tab — and nothing
else:

| Term | Now readable |
| --- | --- |
| `token` (default) | `token_separators`, `tokenizer`, `tokenCount`, `token_count`, `tokens_count`, `drop_tokens_threshold`, `tokenExpiresAt`, `token_ttl` |
| `password` (default) | `passwordless`, `passwordPolicy`, `password_min_length`, `passwordStrength` |
| `ssn` (default), and any term under four letters | a name it is inside without starting or ending a word: `className` |

Every other name the substring rule masked is still masked: `accessToken`,
`tokenString`, `privateKeyPem`, `passwordSalt`, `secretB64`, `secretary`,
`newpassword`, `apiKeyHeader`, `ssnLast4`, and `ssnlast4`, `ssnnumber`,
`cvvcode` and `cvvnumber`, where a short term starts the word. A term you wrote yourself follows
the same rule; to mask a name it now leaves, write the name out.

**Start being masked**, in the GraphQL tab only, are names the GraphQL watcher's
whole-word rule left readable: a term followed by a word that is not a
descriptive tail (`tokenString`, `tokenBudget`, `privateKeyPem`,
`apiKeyHeader`), written inside one word (`newpassword`, `mysecretkey`,
`secretary`), or a word a short term starts (`isPinned` under the default
`pin`, which 0.10.0 had made readable). `shipping`, `spinner` and `topping`
stay readable.

Entries already stored keep what they were stored with.

### `sensitiveHeaders` masks every entry's headers

`security.dataMasking.sensitiveHeaders` was read and documented, and reached
only a replay's response and a microservice message. Each watcher masked a list
of its own: the request watcher five headers (`authorization`, `cookie`,
`set-cookie`, `x-api-key`, `x-auth-token`), the HTTP client and GraphQL watchers
the same five, and a response's headers none at all. So
`sensitiveHeaders: ['x-tenant-key']` stored every request's tenant key, and a
response's `Set-Cookie`, the session it hands out, was stored in the clear.

The collector now applies the header terms, with their defaults, to every set
of headers an entry records — a request's and its response's, an outgoing
call's, a GraphQL operation's and a message's — and matches each header by the
body and query terms as well. Recorded after the upgrade:

- a response's `Set-Cookie`, and any header your terms name, are masked;
- `x-access-token`, `x-refresh-token`, `x-csrf-token` and `proxy-authorization`,
  which were defaults on paper, are masked in requests, outgoing calls and
  GraphQL operations;
- a masked header reads `***REDACTED***` (or your `maskReplacement`), where a
  request's read `***` and an outgoing call's `********`.

`watchers.httpClient.sensitiveHeaders` and `watchers.graphql.sensitiveHeaders`
now add to these for that watcher alone. The GraphQL option takes a list of
names: `{ replace: [...] }` there is a TypeScript error, because a watcher can
no longer unmask what the collector masks. To mask fewer headers, narrow them
for every entry with `security.dataMasking.sensitiveHeaders: { replace: [...] }`.
That now replaces the list everywhere; it used to leave the request watcher's
five masked regardless.

### A credential in a URL's path is masked

Masking reads field names, and a path segment has none, so a Telegram bot
token (`/bot<id>:<token>/…`), a Slack webhook secret
(`/services/T…/B…/<secret>`) and a Discord webhook token
(`/api/webhooks/<id>/<token>`) were stored in every outgoing call's `url` and
`path`. They are masked now wherever a URL is masked. Add an API of your own
with `security.dataMasking.sensitiveUrlPaths`: each capture group of a pattern
is masked. Entries already stored are not rewritten.

```typescript
security: {
  dataMasking: {
    sensitiveUrlPaths: [/\/hooks\/([a-f0-9]{32})/],
  },
}
```

### A thrown object is described with its credentials masked

An application can throw a plain object, or give an exception one as its
`cause`, and NestLens describes it by its contents, as JSON in `message`.
`message` is NestLens's own field, which a term masks only by its exact name,
so the object's keys were never matched: `throw { userId: 1, password: '…' }`
stored the password in the exception's `message`, in the failed request's
`responseBody.error` and in a microservice message's or a gateway event's
`error`. An object is now masked by the body and query terms — yours, and the
defaults — before it is described:
`{"userId":1,"password":"***REDACTED***"}`. An `Error`, and its `message`, are
recorded as before.

### A masked value reads the same in every tab

The collector recorded a masked value as `***REDACTED***`, or your
`security.dataMasking.maskReplacement`. The watchers that mask before it each
wrote their own string, and none of them read `maskReplacement`:

| Where | Before | Now |
| --- | --- | --- |
| GraphQL variables, responses and headers | `***` | `***REDACTED***` |
| HTTP client bodies and headers | `********` | `***REDACTED***` |
| Redis arguments and results under a sensitive key | `***MASKED***` | `***REDACTED***` |
| a request's masked headers | `***` | `***REDACTED***` |

Each reads your `maskReplacement` when you set one. A search, an alert or a
script that looks for one of the old strings finds only entries recorded before
the upgrade. A notification's recipient is still shortened to its first
character (`a***@example.com`), which shows whom it went to rather than hiding
a value.

### Leave out an outgoing call by its path

`watchers.httpClient.ignorePaths` leaves out a call whose URL's path starts
with one of its entries, on any host, the query string aside — the request
watcher's `ignorePaths`, for outgoing calls. A health check a search engine or
a sidecar is polled with every few seconds no longer buries the calls to the
same host that matter:

```typescript
watchers: {
  httpClient: { enabled: true, ignorePaths: ['/health'] },
}
```

`ignoreHosts` leaves out every call to a host. On an axios instance made with a
`baseURL` — called as `instance.get('health')` — both now read the URL axios
sends to: `ignoreHosts` used to see no host there, and the entry recorded the
path alone. Such a call is now recorded with its full URL and host.

### Your exception filter answers, and the exception is recorded

Nest gives an exception to one global filter, the last registered whose
`@Catch()` matches. Two arrangements went wrong:

- A catch-all of yours provided as `APP_FILTER` in your root module is
  registered before NestLens's, so Nest tried NestLens's first, and it
  answered with Nest's default. Measured on a deployment: a 500 where the
  application's filter answers 422. NestLens's filter now records the
  exception and hands it to the filter Nest would have chosen without it,
  answering as Nest does only when there is none — for an HTTP request, a
  GraphQL resolver (where NestLens's filter rethrew, so your filter's
  `GraphQLError` never reached the client) and a microservice message alike.
  **What your application answers is what it answered before NestLens was
  installed.**
- A catch-all passed to `app.useGlobalFilters()`, or provided in a module
  imported after `NestLensModule`, is tried first and took every exception,
  so none was recorded. The request watcher now notes what a handler, an
  interceptor or a pipe throws before any filter runs, so these are recorded
  too.

A request gets one exception entry, as in 0.20.3: the exception its answer was
made from. When an interceptor of yours maps the handler's error to another —
`catchError(() => throwError(() => new BadGatewayException()))` — the entry is
the mapped one, with the original in its new `cause` field, shown under
**Caused By**.

What is thrown before a handler runs — by a guard or a middleware, or for a
route that does not exist — reaches no interceptor, and is recorded only when
NestLens's filter is the one Nest hands it to. The exception watcher's status
says which filter is ahead of it and what that leaves unrecorded; see
[Exception Filters Integration](../watchers/exception.md#exception-filters-integration).

### A GraphQL operation and what its resolvers did share a request

The Apollo and Mercurius adapters gave each operation a request id of its own,
while the queries, log lines and outgoing calls its resolvers made carried the
HTTP request's. None of them could be found from the operation. An operation
now takes the HTTP request's id, so they sit together on its detail page and
under its request filter. Several operations batched into one HTTP request
share it, as they share the request. A subscription, which has no HTTP request,
keeps an id of its own.

### Request replay, off unless you switch it on

A recorded request's page can send it through the application again, edited:
[Request Replay](../dashboard/request-replay.md). Nothing changes until you
write `replay: { enabled: true }`, and even then it refuses to run in
production until `replay.allowedEnvironments` names it.

What you will see once it is on:

- `request replay on` in the startup line, and a **Replay** button on request
  pages.
- Replayed requests in the Requests tab, tagged `REPLAY`, with
  `payload.replayOf` set to the entry each was sent from.
- `GET …/api/replay/status` and `POST …/api/replay`, and the
  `get_replay_status` and `replay_request` tools; `nestlens-mcp` lists
  `replay_request` disabled unless started with `--allow-write`.

A replay is handed to the application's HTTP server in process, so it never
leaves the process and needs a plain HTTP server; an application serving
HTTPS or HTTP/2 itself answers `503 ERR_REPLAY_UNAVAILABLE`.

### NestLens's own paths are recognised in any letter case

Express matches routes without case by default, so `/NESTLENS/__nestlens__/…`
reached NestLens's API while the replay's check compared case and let it
through. NestLens's mount and API paths are now compared without case, decoded:
a replay to one of them is refused, and a request to one is treated as
NestLens's own traffic rather than recorded.

### Changing something takes a same-origin request

The routes that change something — `POST recording/pause`, `recording/resume`,
`pruning/run`, `DELETE entries`, `PATCH entries/:id/resolve` and `unresolve`,
the tag and monitored-tag `POST`s and `DELETE`s — relied on `NestLensGuard`
alone, so a page on another site could make a browser the guard lets in send
them. They now refuse what a cross-site page sends; see
[Cross-Site Requests](../security/access-control.md#cross-site-requests).

Nothing changes for the dashboard, `curl`, scripts or `nestlens-mcp`. A tool
that calls these routes from a browser page on another origin is refused with
`403`; call them from the server side, or from the dashboard's own origin. A
body sent as anything but `application/json` is refused with `415`.

## 0.20.x → 0.20.3

Nothing to edit, unless your code called `DataMaskerService.maskUserInfo`: it
is gone. A masking term reaches a field NestLens defines for an entry only when
the term is that field's name, and `sensitiveUserFields` is applied.

### A term reaches NestLens's own fields only by their exact name

A term in `security.dataMasking.sensitiveParams` matches any field name that
contains it, and it used to be compared that way with every name in an entry —
NestLens's own included. A deployment that added `code` to hide one-time
passwords had every request stored with `statusCode: '***REDACTED***'`, so its
`events: 'failures'` webhook never fired for a 5xx and the dashboard's status,
ERROR and SUCCESS tags, stats and filters had nothing to read. `id`, `key`,
`status`, `name`, `type` and `time` did the same to other entry types.

Your application's fields are matched exactly as before. A field NestLens
defines — listed in
[What a Term Is Compared With](../security/data-masking.md#what-a-term-is-compared-with)
— is now masked only by a term that **is** its name, compared without case,
underscores or dashes:

| Term | Before | Now |
| --- | --- | --- |
| `code` | `statusCode`, an exception's `code`, `body.code` | an exception's `code`, `body.code` |
| `id` | `userId`, `subscriptionId`, `batchId`, `user.id`, `body.id` | `user.id`, a gate's `userId`, `body.id` |
| `name` | `operationName`, `fieldName`, every `name` | every `name` |
| `type` | `operationType`, `parentType`, every `type` | every `type` |
| `message`, `query`, `key` | those fields, and every longer name containing them | those fields, and every data field containing them — `keyPattern` included — but not `messageCount` or `queryHash` |

What a substring term no longer reaches is a NestLens field whose name merely
contains it — `statusCode` under `code`, `operationName` under `name`,
`queryHash` under `query`, and the NestLens fields inside a structure whose name
contains it: under `error`, a GraphQL error's `path` and `locations` (its
`message` and `extensions` stay masked); under `req`, an exception request's
`method` and `url` (its `body` stays masked). If you relied on that to hide one,
name it exactly: `sensitiveParams: ['statusCode']` still masks it, and
`['errors']` still masks the whole list. Every field your application supplied,
and every NestLens field you named exactly, is masked as before.
Entries already stored keep what they were stored with.

### `sensitiveUserFields` is applied

`security.dataMasking.sensitiveUserFields` was read and documented, and never
applied: `sensitiveUserFields: ['email']` stored every signed-in user's address.
It now masks the recorded user — a request's and a GraphQL operation's `user`,
and a gate check's `userEmail`, `userName` and `userRoles` — so entries recorded
after the upgrade hide fields they used to show if you configured it. See
[Default Masked User Fields](../security/data-masking.md#default-masked-user-fields).

### `DataMaskerService.maskUserInfo` is removed

`maskUserInfo(user)` was a public method of `DataMaskerService`, and 0.20.3
removed it, in a patch release, when it made NestLens mask the recorded user
itself. It should have been listed here then. NestLens never called it, which
is why `sensitiveUserFields` was never applied. The class was never exported
from `nestlens` and its files are outside the package's `exports`, so no
supported import reached it. Code that found its way to the method anyway no
longer compiles on 0.20.3, and in JavaScript the call throws a `TypeError`.

There is no method that replaces it, and nothing to call: list the fields in
`security.dataMasking.sensitiveUserFields` and NestLens masks them in every
user it records.

```typescript
NestLensModule.forRoot({
  security: {
    dataMasking: { sensitiveUserFields: ['email', 'phone'] },
  },
});
```

If you masked a user object of your own with it, for a log line or a response,
that is application code, and NestLens no longer offers a helper for it.

## 0.19.x → 0.20.0

Nothing to edit. A watcher that is switched on and records nothing now says so
at warning level.

### A startup warning for watchers with nothing to observe

Each watcher that needs something handed over — the Redis client under
`NESTLENS_REDIS_CLIENT`, an axios instance under `NESTLENS_HTTP_CLIENT`, a
queue through `setupQueue()`, `NestLensLogger` installed as the application
logger — used to say it had none at debug level, and its tab stayed empty. When
bootstrap ends, one warning now lists every such watcher with the reason and the
page that shows the fix:

```text
WARN [NestLens] 1 enabled watcher is recording nothing, so its tab stays empty:
  watchers.log: NestLensLogger is not the application logger and nothing has called it: app.useLogger(app.get(NestLensLogger)) installs it. Fix: https://nestlens-docs.vercel.app/docs/watchers/log#using-nestlens-logger
Switch off one you do not use with `watchers.<name>: false`. GET /nestlens/__nestlens__/api/watchers reports every watcher as it is now.
```

`log` and `query` are on by default, so an application that never installed
`NestLensLogger`, or has no TypeORM `DataSource` or Prisma client, sees the
warning on its first start after upgrading. Either fix what it names or switch
the watcher off — `watchers: { log: false }` — and it is not printed again.
An application with a `@Catch()`, `@Catch(Error)` or `@Catch(Object)` exception filter of its own
registered after NestLens's — `app.useGlobalFilters()`, or `APP_FILTER` in a module imported
after `NestLensModule` — sees `watchers.exception` in it too: that filter takes
every exception first, and NestLens has never recorded one there. See
[Exception Filters Integration](../watchers/exception.md#exception-filters-integration).

`GET /nestlens/__nestlens__/api/watchers` and the dashboard report the same
states; see [Is a watcher recording?](../watchers/overview.md#is-a-watcher-recording)

## 0.18.x → 0.19.0

Nothing to edit in the application. The MCP server moves to a package of its
own.

### The MCP server is the `nestlens-mcp` package

```bash
npx -y nestlens-mcp --url http://localhost:3000/nestlens
```

`nestlens-mcp` is published with `nestlens`, at the same version, and depends on
the MCP SDK itself. `@modelcontextprotocol/sdk` no longer has to be installed in
your project for the command; it is still an optional peer of `nestlens` for
[`nestlens/mcp`](../integrations/mcp.md#using-it-from-code), the server used
from your own code. The same command now works from your project and from
anywhere else, and an MCP client config that runs `npx nestlens-mcp` keeps
working: npx finds the package on npm.

### `nestlens` no longer has a `nestlens-mcp` bin

The command belongs to the new package alone. Two declarations of the same bin
made npm link whichever it met first — usually the library's, which fails
without the SDK — and refused a global install of the second.

Three setups notice:

| You have | What happens | Change |
| --- | --- | --- |
| A script that runs `nestlens-mcp` from `node_modules/.bin` — an npm script `"mcp": "nestlens-mcp …"`, or the path itself | After upgrading `nestlens`, the command is not found | `npm install --save-dev nestlens-mcp`, or call `npx -y nestlens-mcp` |
| The `npx -y -p nestlens -p @modelcontextprotocol/sdk nestlens-mcp` form the guide gave for Claude Desktop | `sh: nestlens-mcp: command not found` — neither package it names has the bin now | `npx -y nestlens-mcp`, the same arguments after it |
| A project still on `nestlens` 0.18 or older, without the SDK | `npx nestlens-mcp` runs the old library's bin, which stops at *@modelcontextprotocol/sdk is not installed* | Name the package's release so npx fetches it: `npx -y nestlens-mcp@latest`, or upgrade `nestlens` |

`nestlens-mcp` reads its tool list from your application, so a newer
`nestlens-mcp` works against an older `nestlens` that serves one. To run the
release that matches yours, name it: `npx -y nestlens-mcp@0.19.0`.

## 0.18.0 → 0.18.1

Nothing to edit. One failure gives different advice.

### The right advice when better-sqlite3's addon does not load

With `storage.driver: 'sqlite'`, an installed `better-sqlite3` whose native
addon is missing or will not load used to be read as a problem with the
database file: NestLens logged *Could not open the SQLite database* and advised
moving `storage.sqlite.filename`. The file had nothing to do with it. NestLens
still falls back to in-memory storage and the application still starts — a
debugging tool should not be the reason a deployment does not — but the error
now names the addon and the two commands that build it:

```bash
npm install-scripts approve better-sqlite3 --no-allow-scripts-pin
npm rebuild better-sqlite3
```

The addon goes missing when npm 12 blocks better-sqlite3's install script — it
runs only when your `package.json` allows it, see
[SQLite storage on npm 12](./installation.md#sqlite-storage-on-npm-12) — and
stops loading after a Node upgrade without a rebuild, where
`npm rebuild better-sqlite3` alone is enough. The in-memory and Redis drivers,
a database file that cannot be opened, and a `better-sqlite3` that is not
installed at all behave as before.

## 0.17.x → 0.18.0

Nothing to edit. Three things change: the Node.js floor, the `better-sqlite3`
NestLens installs, and — already in 0.17.3 — the browsers the dashboard supports.

### Node 20 is no longer supported

`engines` now asks for **Node 22.13 or newer**. Node 20 reached end-of-life on
30 April 2026 and stopped receiving security updates; under
[the policy](./versioning-and-support.md#how-long-a-version-stays-supported) it
should have left with 0.10 and stayed until 0.18. The matrix is now Node 22, 24
and 26 — Node 26 has been LTS since 28 October 2026 and was previously
untested — on every NestJS from 9 to 12.

The floor is 22.13 rather than 22.0 because NestJS 12 and `@nestjs/cache-manager`
12 are ESM only. Node loads an ES module through `require` from 22.12; on 22.11
NestLens fails at its first `require('@nestjs/common')` with `ERR_REQUIRE_ESM`
on NestJS 12, and 22.12 prints an `ExperimentalWarning` about it at every boot,
which 22.13 no longer does — see
[NestJS 12 and Node.js](./installation.md#nestjs-12-and-nodejs). CI runs 22.13.0
itself, not only the newest 22.x.

An application on NestJS 9 to 11 still on Node 20 will most likely keep working
for now, but it is no longer tested, and a future release may use something
Node 20 does not have. If `npm install` now warns about the engine, the fix is
to upgrade Node rather than to pin NestLens.

### `better-sqlite3` 12 is the one installed

NestLens lists `better-sqlite3` as an optional dependency so that the SQLite
driver works without a second install. It asked for the 11 line, while every
test ran on 12. The 11 line has no prebuilt binary for Node 26 and does not
compile there, so npm skipped it without an error and `storage.driver: 'sqlite'`
answered *SQLite storage requires better-sqlite3 to be installed*. It now asks
for `^12.11.1`, which installs prebuilt on Node 22, 24 and 26.

The peer range narrows to match, from `^11.0.0 || ^12.0.0 || ^13.0.0` to
`^12.0.0`. npm installs NestLens's own copy whatever the application has, so 11
and 13 were never what NestLens ran on by default, and nothing tested them. An
application on 11 or 13 keeps its own and gets a second copy nested under
`nestlens`; nothing to change.

### The dashboard needs a current browser

Since 0.17.3 the dashboard's stylesheet is built with Tailwind CSS 4, which
relies on cascade layers, `@property` and `color-mix()`. The dashboard needs
Chrome or Edge 111+, Firefox 128+ or Safari 16.4+; it was previously documented
for Chrome 90, Firefox 88 and Safari 14. An older browser still loads it but
does not style it correctly. Nothing changes in your application or its
configuration, and on a supported browser the dashboard looks as it did. See
[Browser Support](../dashboard/overview.md#browser-support).

## 0.16.x → 0.17.0

One edit, and only if you wrote `storage.redis.maxEntries`; and on NestJS 9, an
upgrade to 9.4.3 if you are below it. The rest is behaviour: several watchers
that recorded nothing in a documented setup start recording.

### NestJS 9 means 9.4.3 or later

The peer range was `^9.0.0`, and nothing tested below 9.4.3 — the release CI
installs for the NestJS 9 row. Measured on 9.0.0, the library does not
type-check (`TS1239` on its own `@Inject` parameters), and with type-checking
off 17 tests still fail. The
range is now `^9.4.3 || ^10.0.0 || ^11.0.0 || ^12.0.0` for `@nestjs/common` and
`@nestjs/core`. An application on `^9.x` gets 9.4.3 from a fresh install; one
whose lockfile holds 9.0 to 9.3 updates with `npm update @nestjs/common
@nestjs/core`.

### `storage.redis.maxEntries` is gone

It compiled and did nothing: the factory wrote `storage.maxEntries` over it.
Now it is a compile error. Move the value to the setting that was in effect all
along:

```typescript
// before — ignored
storage: { driver: 'redis', redis: { url, maxEntries: 50_000 } }
// after
storage: { driver: 'redis', maxEntries: 50_000, redis: { url } }
```

A `RedisStorage` constructed by hand still takes `maxEntries`, through
`RedisStorageOptions`.

### Watchers find their host in any module

A token such as `NESTLENS_GATE_SERVICE` or `NESTLENS_REDIS_CLIENT` — and
`CACHE_MANAGER` — provided in `AppModule` or a feature module never reached its
watcher, which recorded nothing. It is found now, wherever it is provided, and
every provider of it is recorded. If you had such a provider, entries of that
type start appearing. See
[Handing a watcher your service](../watchers/overview.md#handing-a-watcher-your-service).

### `NestLensModule` is global and exports its watchers

Every opt-in watcher and `NestLensLogger` are provided and exported whether or
not they are switched on, so a service can take one in its constructor, and
`app.get(NestLensLogger)` works with `enabled: false` or `watchers.log: false`.
Off, a watcher's manual methods do nothing and it installs nothing.
A key written without a value — `watchers: { gate: undefined }`, or
`path: process.env.NESTLENS_PATH` with the variable unset — now means not
configured, anywhere in the configuration: the default stands, which for an
opt-in watcher is off.

### Entries that read differently

- **Event `duration`** is the time the listeners took — `emit` until its
  synchronous listeners return, `emitAsync` until every listener settles. It
  used to run to the next `setImmediate`, including whatever the emitting code
  did afterwards; expect smaller numbers.
- **Log `metadata`** is recorded: the plain object passed after the message.
  It is masked like every payload; keep secrets out of log calls as before.
- **Gate checks** are read by argument type: a second argument that is not a
  string is the subject, not the action. `allows('update-post', post, user)`
  records action `allows`, subject `Post` and the user's id.
- **Cache `clear()`** is recorded, as `clear` on key `*` — the call that empties
  cache-manager 6 and 7.
- **Prisma 6.14 and 7** are recorded by the query watcher once the client is
  built with query logging; a warning says so when it is not. See
  [Prisma](../integrations/prisma.md).
- **Views** answered through a callback — `render(name, locals, cb)`, Express's
  `app.render` — are timed until they call back and recorded with their output;
  they used to be recorded at once, empty. Locals that point back at themselves
  are recorded instead of `{ _error }`.
- **Counts can drop.** Two `NestLensModule.forRoot()` imports in one application
  record a host once, where each call used to be recorded twice; a warning at
  startup names the duplicate import.

### New warnings at startup

- A host provided under a token with request or transient scope is refused,
  with a warning naming the token: there is no single instance to record.
- A Prisma 6.14 or 7 client built without query logging, as above.

## 0.7.x → 0.8.0

Two changes need your attention. Both are quick, and the second one usually
needs nothing at all.

### Removed configuration fields

Fields deprecated since `0.4.0` are gone. If you are still using them, NestJS
will report an unknown property at compile time:

| Removed | Use instead |
| --- | --- |
| `storage.type` | `storage.driver` |
| `storage.filename` | `storage.sqlite.filename` |
| `allowedIps` (top level) | `authorization.allowedIps` |
| `canAccess` (top level) | `authorization.canAccess` |

```typescript
// Before
NestLensModule.forRoot({
  storage: { type: 'sqlite', filename: '.cache/nestlens.db' },
  allowedIps: ['192.168.1.*'],
  canAccess: (req) => Boolean(req.user?.isAdmin),
});

// After
NestLensModule.forRoot({
  storage: { driver: 'sqlite', sqlite: { filename: '.cache/nestlens.db' } },
  authorization: {
    allowedIps: ['192.168.1.*'],
    canAccess: (req) => Boolean(req.user?.isAdmin),
  },
});
```

Nothing else changes — the fields were already forwarded to these locations, so
the behaviour is identical.

### NestLens responses no longer pass through your global interceptors

NestLens now writes its own HTTP responses, which keeps the dashboard and its
API out of your application's response pipeline.

**Most applications need no change.** This is a fix: if you register a global
interceptor that reshapes responses — the common "wrap everything in
`{ success, data }`" pattern — it used to apply to NestLens too, and the result
was a dashboard that would not load:

```
GET /nestlens        → 200 application/json   ← should have been HTML
                       {"success":true,"data":{"options":{"type":"text/html"}}}
GET /nestlens/…/api  → {"success":true,"data":{"success":true,"data":[…]}}
                                               ↑ wrapped twice; the dashboard
                                                 read undefined
```

You only need to act if you were **deliberately** rewriting NestLens responses
from a global interceptor — masking fields in the dashboard's API payloads, for
example. That no longer takes effect; use
[`filter` / `filterBatch`](../advanced/filtering-entries.md) or
[data masking](../security/data-masking.md) instead, which apply to entries as
they are recorded rather than to the HTTP response.

Global **guards** and **exception filters** for your own routes are unaffected.

### New: reverse proxy support

Not breaking — new and off by default. If a proxy serves NestLens under a
stripped path segment, see
[`trustProxy`](../configuration/basic-config.md#trustproxy).

### Also in this release

The dashboard bundle is now read from disk once and kept in memory, and its
fingerprinted assets are served with a long-lived `Cache-Control` while
`index.html` stays `no-cache`. Nothing to configure; the dashboard just costs
your application less per load. See
[performance](../advanced/performance.md#serving-the-dashboard).

## Two storage fixes worth knowing about

**Pruning on SQLite deleted more than it was asked to.** SQLite writes
`created_at` as `2026-08-12 21:55:45` while a JavaScript `Date` arrives as
`2026-08-12T21:25:45.292Z`, and the two were compared as text: the eleventh
character decides, a space sorts before a `T`, and so every entry recorded on
the cutoff's date or earlier read as older than the cutoff whatever its time.
Automatic pruning therefore emptied the day's entries, and the same comparison
made date-range filtering in the dashboard wrong. That release compared both
sides through SQLite's `datetime()`; a later one writes `created_at` in the same
ISO format as the parameter and converts the rows already in the file when the
storage opens, so the comparison is plain text order and the index answers it.
No action needed; entries already deleted are gone.

**Monitored tags are normalised.** Entry tags have always been stored upper-cased
so that `slow` and `SLOW` are one tag; monitored tags were stored exactly as
typed, and the dashboard looks a monitored tag up among the entry tags to count
it. Monitoring `checkout` therefore always showed **0 entries**, on every
backend. Monitored tags now go through the same normalisation, and the count
matches on both sides regardless of what is already stored.

## The package now declares what it publishes

NestLens ships an `exports` map. Two entry points are public:

```ts
import { NestLensModule } from 'nestlens';
import { SqliteStorage } from 'nestlens/storage/sqlite';
import { RedisStorage } from 'nestlens/storage/redis';
```

Everything else under `dist/` is internal and no longer importable. If you were
reaching into the build layout — `nestlens/dist/core/storage/sqlite.storage` was
the one this documentation suggested — switch to the entry point above; it is
the same class.

```diff
- import { SqliteStorage } from 'nestlens/dist/core/storage/sqlite.storage';
+ import { SqliteStorage } from 'nestlens/storage/sqlite';
```

This is deliberately a pre-1.0 change. Without a map, every internal file was
importable, and `1.0`'s promise to freeze the API would have frozen the folder
structure with it — moving a service between directories would have become a
breaking change.

NestLens is published as **CommonJS** and stays that way. It loads correctly in
an ESM application through Node's interop (`import { NestLensModule } from
'nestlens'` works), and a dual build would add a second copy of the decorators
and their metadata for no gain.

## NestJS 12

NestLens supports NestJS 12 alongside 9, 10 and 11, with
`@nestjs/graphql`, `@nestjs/apollo` and `@nestjs/mercurius` 14 and
`@nestjs/cache-manager` 12. Nothing in your NestLens configuration changes.

The Node.js floor on NestJS 12 is higher than on 9 to 11, and AWS Lambda needs
a flag: see [NestJS 12 and Node.js](./installation.md#nestjs-12-and-nodejs).

NestLens itself stays CommonJS, which is what NestJS's migration guide expects
of a library: the application keeps its module format, and so does everything it
loads.

## Dashboard deep links on NestJS 9 and 10

A fix, independent of NestJS 12, with nothing to change on your side.

On NestJS 9 or 10 with Express 5 somewhere else in the dependency tree —
`@modelcontextprotocol/sdk`, which NestLens's MCP server uses, brings it — npm
hoists Express 5 and nests the adapter's Express 4 under
`@nestjs/platform-express`. NestLens read the hoisted one, mounted the
dashboard's catch-all in Express 5's syntax on an Express 4 router, and every
deep link into the dashboard (`/nestlens/requests/42`) answered 404. It now
reads the Express the adapter actually loads.

## Verified NestJS and Node versions

The matrix every release is tested against is on
[versioning and support](./versioning-and-support.md#supported-nestjs-and-node-versions).

### Node 18 is no longer supported

From 0.9.0, `engines` asked for **Node 20 or newer**. Node 18 reached end-of-life in
April 2025 and stopped receiving security updates; the matrix then covered Node
20, 22 and 24, including Node 24, which had been LTS since October 2025 and was
previously untested.

Nothing in NestLens requires a Node 20 feature today, so an application still on
Node 18 will most likely keep working — but it is no longer tested, and a future
release may use something Node 18 does not have. If `npm install` now warns
about the engine, the fix is to upgrade Node rather than to pin NestLens.
