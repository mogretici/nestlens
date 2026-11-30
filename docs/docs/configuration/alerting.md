---
sidebar_position: 6
---

# Alerting

Send entries to Slack, Discord or your own endpoint as they are collected. By
default only exceptions trigger an alert.

Alerting is off unless you configure it.

```typescript
NestLensModule.forRoot({
  alerting: {
    enabled: true,
    webhooks: [
      {
        url: process.env.SLACK_WEBHOOK_URL!,
        type: 'slack',
      },
    ],
  },
});
```

That is enough to get a message in Slack whenever your application throws.

## Options

### `alerting`

| Option | Type | Default | Description |
|---|---|---|---|
| `enabled` | `boolean` | `false` | Turns alerting on |
| `webhooks` | `AlertingWebhook[]` | `[]` | One or more destinations |
| `timeoutMs` | `number` | `5000` | Per-delivery timeout |

### `AlertingWebhook`

| Option | Type | Default | Description |
|---|---|---|---|
| `url` | `string` | — | Where to POST |
| `type` | `'slack' \| 'discord' \| 'generic'` | `'generic'` | Payload shape |
| `events` | `EntryType[] \| 'failures'` | `['exception']` | Entry types that trigger this webhook, or `'failures'` — see [Choosing what to alert on](#choosing-what-to-alert-on) |
| `throttleMs` | `number` | `60000` | Minimum gap between alerts sharing a dedup key |

## Payload shapes

**Slack** — an incoming-webhook message:

```json
{ "text": "🔭 *NestLens* — TypeError\nCannot read property 'id' of undefined (GET /orders)" }
```

**Discord** — the same text under `content`:

```json
{ "content": "🔭 *NestLens* — TypeError\nCannot read property 'id' of undefined (GET /orders)" }
```

**Generic** — structured JSON for your own handler:

```json
{
  "event": "exception",
  "entry": {
    "id": 42,
    "type": "exception",
    "requestId": "b6f1…",
    "title": "TypeError",
    "description": "Cannot read property 'id' of undefined (GET /orders)"
  }
}
```

The title and the description say what failed, for each kind of entry that
can page:

| Entry | Title | Description |
|---|---|---|
| exception | its name | its message, and the route or message it was thrown in |
| error or fatal log line | `ERROR log (<context>)` or `FATAL log (<context>)`; without a context, `ERROR log` | the first line of the message — Nest's `ExceptionsHandler` logs the stack there, and its first line is `Error: <message>` |
| request | `Request failed` | `POST /orders → 503` |
| GraphQL operation | `GraphQL operation failed` | `mutation PlaceOrder → 500`, and its first error |

A message adds at most 500 characters to a page — Telegram refuses a message
over 4096 — and what is sent is the masked entry. Any other type is announced
as `New <type> entry`.

## Throttling

The same failure usually fires many times in a row. Each webhook keeps a dedup
key per entry and refuses to send again until `throttleMs` has passed:

- **Exceptions** are keyed by name, where they were thrown and message, with
  the numbers, UUIDs, email addresses and URLs in it left out — so a repeating
  `TypeError` is sent once a minute rather than once per request, whichever
  order id it failed on
- **Requests** are keyed by method, path and status
- **Queries, logs, commands, gates and batches** are keyed by their family —
  the same statement, the same message
- **Everything else** is keyed by its type alone

`throttleMs: 0` turns throttling off.

## Multiple destinations

Each webhook has its own event list and its own throttle:

```typescript
NestLensModule.forRoot({
  alerting: {
    enabled: true,
    webhooks: [
      {
        url: process.env.SLACK_WEBHOOK_URL!,
        type: 'slack',
        events: ['exception'],
      },
      {
        url: 'https://ops.internal/nestlens',
        type: 'generic',
        events: ['exception', 'job'],
        throttleMs: 0,
      },
    ],
  },
});
```

## Failure handling

Alerting never interferes with your application:

- Deliveries are fire-and-forget — request handling is not blocked
- Each delivery has its own timeout (`timeoutMs`, default 5s)
- A webhook that errors or times out is logged and ignored; the entry is still
  recorded normally

A dead webhook URL will not slow down or break your app.

The log line names the webhook by its position in `webhooks` and its host,
never by its URL:

```text
WARN [AlertingService] webhook #2 (api.telegram.org) responded 401
```

A chat webhook's URL is its credential — Telegram's bot token is in the path,
and so are Slack's and Discord's secrets — so a failed delivery cannot put one
in your logs. Before 0.20.1 the line quoted the URL whole; if alerts failed on
an earlier version, treat a token that appeared in those logs as exposed and
rotate it.

## Choosing what to alert on

`events` accepts any entry type, or the word `'failures'`:

{/* snippet: skip */}

```typescript
events: 'failures'               // everything that went wrong, whatever its type
events: ['exception']            // default — exceptions only
events: ['exception', 'job']     // add background jobs, failed or not
events: ['exception', 'query']   // noisy; pair with a filter
```

`'failures'` is what a pager is usually for and takes a list plus an entry
filter to say otherwise: exceptions whose request was answered 5xx (or that no
request ran), 5xx requests, failed GraphQL operations that stand for a 5xx,
failed jobs, schedules, mail and notifications, and `error` and `fatal` logs. A
4xx is deliberately not among them — a malformed query is the caller's
mistake, and a webhook anyone with curl can ring is a pager anyone with curl
can ring.

On an HTTP route, what the client was answered decides, and one failed request
is one alert:

- **An exception an HTTP request ended in** carries the status the request was
  answered with (`status` on the entry). Below 500 it is not a failure — a
  `BadRequestException`, or a missing record your own exception filter answers
  with a 404 — and it is still recorded, on the Exceptions page as before,
  except under `preset: 'failures-only'`, which keeps exceptions by this same
  rule.
- **The request and its exception are one failure.** Both are recorded, and
  `'failures'` sends whichever arrives first — usually the exception, which
  carries the message — and not the other.
- **A handler that threw but was answered below 500** — a catch-all filter that
  turns every error into a 422 — is recorded with `failed: true` and the
  `ERROR` tag, and kept by `failures-only`, but does not page: the answer said
  it was the caller's. To be paged for every exception, whatever was answered,
  name the type: `events: ['exception']`.

A list of types is taken as written: `['exception', 'request']` announces both
entries of a failed request.

The same holds on a GraphQL API: a failed operation's exceptions, one per error
a resolver threw, and its `graphql` entry share the request's id and page once.
And for an `error` or `fatal` log line recorded while a request ran — Nest's
`ExceptionsHandler` logs every 5xx it answers, and a catch-all filter usually
does too: it is part of that request's failure, not a second one. A request
that answered fine but logged an error pages once for it.

For finer control — say, only exceptions from a specific route — use the
[entry filter](/docs/advanced/filtering-entries) to drop entries before they
reach the collector. Anything filtered out never triggers an alert.

:::info On a GraphQL API
`['exception']` covers resolvers too: the [GraphQL watcher](/docs/watchers/graphql)
records what a resolver threw as an `exception` entry beside the operation, so
this webhook fires for it. A malformed query is not among them — nobody threw,
the caller made the mistake, and a webhook anyone with curl can trigger is a
pager anyone with curl can ring.

`'failures'` reads the `status` that entry carries — what the error stands for,
since a GraphQL response is a 200 however its fields failed: the error's
`extensions.http.status`, an `HttpException`'s status, Apollo's
`extensions.code` (`BAD_USER_INPUT` 400, `UNAUTHENTICATED` 401, `FORBIDDEN`
403, `NOT_FOUND` 404), else 500. A resolver's `UnauthorizedException`,
`ForbiddenException`, `NotFoundException` or `BAD_USER_INPUT` does not page; a
`TypeError` does. One request pages once however many of its resolvers fail —
the first failure is sent, with its message. A batch — Apollo's
`allowBatchedHttpRequests`, Mercurius's `allowBatchedQueries` — is one request:
its operations are recorded apart, each with its own errors, resolvers and N+1
warnings, under the request's one id, and page once.

Adding `'graphql'` alerts on *every* operation rather than the failed ones;
narrow it with a filter if that is what you want:

```typescript
sampling: { rate: 0, always: ['exception', 'graphql'] },
filter: (entry) => entry.type !== 'graphql' || entry.payload.hasErrors === true,
```

`sampling` runs before `filter`, which is why the type has to be named in both.
:::

### Sending somewhere else

`type: 'slack'` posts `{ "text": "..." }`, which is also what Telegram's
`sendMessage` accepts — pointing a Slack-shaped webhook at
`https://api.telegram.org/bot<token>/sendMessage?chat_id=<id>` works with no
adapter in between. Confirmed against a real bot. Anything that accepts a
JSON body with a `text` field works the same way; `type: 'generic'` posts the
whole entry when the receiver wants the detail.
