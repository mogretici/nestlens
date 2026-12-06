---
sidebar_position: 4
---

# Data Masking

NestLens automatically masks sensitive data to protect credentials, tokens, and personal information from being stored in logs.

## Overview

Data masking protects:
- Authentication tokens and passwords
- API keys and secrets
- Card numbers, card verification codes and national identifiers
- Session cookies and credentials
- Database connection strings

### What it does not protect

Masking works by field name, and the names it knows are credentials and
payment details. Everything else your application handles reaches storage as
it was — including personal data that is not a credential:

```json
{ "email": "ada@example.com", "phone": "+44 7700 900000", "dateOfBirth": "1990-01-01" }
```

That is deliberate: a mail watcher that hid every recipient would have nothing
to show, and the body you are debugging is usually the point. Where a field is
sensitive in your domain, name it — `sensitiveParams` is read on every payload,
and [Masking Only What You Name](#masking-only-what-you-name) narrows the list
instead of extending it:

```typescript
security: {
  dataMasking: {
    sensitiveParams: ['email', 'phone', 'dateOfBirth', 'iban'],
  },
}
```

## Automatic Masking

NestLens automatically masks sensitive data across different watchers.

### HTTP Request Headers

Sensitive headers are automatically masked:

{/* snippet: skip */}

```typescript
// Original request
headers: {
  'authorization': 'Bearer eyJhbGciOiJIUzI1NiIsInR5cCI6IkpXVCJ9...',
  'x-api-key': 'sk_live_1234567890',
  'cookie': 'session=abc123; token=xyz789'
}

// Stored in NestLens
headers: {
  'authorization': '***REDACTED***',
  'x-api-key': '***REDACTED***',
  'cookie': '***REDACTED***'
}
```

### Masked Header Patterns

These terms, and any you add with `security.dataMasking.sensitiveHeaders`,
are applied to every set of headers an entry records — a request's and its
response's, an outgoing call's, a GraphQL operation's and a microservice
message's — by the collector, so a header is masked the same way in every tab.
A header is matched by the [usual rule](#how-a-field-name-is-matched) and by the
[body and query terms](#default-masked-bodyquery-parameters) as well. By
default, these 9 are masked (case-insensitive):

- `authorization`
- `cookie`
- `set-cookie`
- `x-api-key`
- `x-auth-token`
- `x-access-token`
- `x-refresh-token`
- `x-csrf-token`
- `proxy-authorization`

The default replacement string is `***REDACTED***`.

### HTTP Client Requests

Outbound calls have their headers masked by the terms above. A header that only
outgoing calls carry can be added for them alone; the GraphQL watcher's
`sensitiveHeaders` does the same for operations:

```typescript
// HTTP Client Watcher config
NestLensModule.forRoot({
  watchers: {
    httpClient: {
      // On top of security.dataMasking.sensitiveHeaders and its defaults
      sensitiveHeaders: ['accesskey', 'x-firebase-appcheck'],
    },
  },
})
```

A body it records — from an axios instance handed over, or from a `fetch`
call on Node 24 and later — is read into its fields when it is JSON or a form,
even when it arrives as a string, so a term reaches the fields inside it.
Calls recorded through Node's diagnostics channels have their headers and URL
masked the same way; see the [HTTP Client watcher](../watchers/http-client.md#zero-config-capture-through-diagnostics-channels).

## Redis Data Masking

Redis keys containing sensitive patterns are automatically masked.

### Auto-Masked Key Patterns

A key containing one of these, ignoring case, keeps the key and has every other
argument and the result replaced with `maskReplacement` — `***REDACTED***`
unless configured:

- `password`
- `token`
- `secret`
- `auth`
- `key`
- `credential`
- `session`

### Example

{/* snippet: skip */}

```typescript
// Command: redis.set('user:token:abc', 'secret-value')

// Stored as:
{
  command: 'set',
  args: ['user:token:abc', '***REDACTED***'],
  result: '***REDACTED***'
}

// Command: redis.get('user:name')

// Stored as:
{
  command: 'get',
  args: ['user:name'],
  result: 'John Doe'  // Not masked
}
```

## Model Data Masking

Entity data, when `captureData` is on, goes through the same masker as every
other payload: a field is masked when one of the
[body and query parameter terms](#default-masked-bodyquery-parameters) covers its name
([how a name is matched](#how-a-field-name-is-matched)), and its value is
replaced with `maskReplacement` — `***REDACTED***` unless configured.
Adding a term to `sensitiveParams` therefore masks it in entities too.

### Example

{/* snippet: skip */}

```typescript
// User entity
{
  id: 123,
  email: 'user@example.com',
  password: 'hashed_password',
  apiKey: 'sk_live_123456',
}

// Stored in NestLens
{
  id: 123,
  email: 'user@example.com',
  password: '***REDACTED***',
  apiKey: '***REDACTED***',
}
```

### Disable Data Capture

For maximum security, disable data capture entirely:

```typescript
NestLensModule.forRoot({
  watchers: {
    model: {
      captureData: false,  // Don't capture entity data at all
    },
  },
})
```

## Query Parameters

A statement's parameters are positional — `["ada@example.com", "$2b$10$…"]` —
so no field name marks them. The statement does, beside each placeholder, and
the query watcher masks a value bound to a column that a
[body and query term](#default-masked-bodyquery-parameters) — built in, or from
`sensitiveParams` — covers, before the entry is stored:

```text
INSERT INTO "user" ("email", "password") VALUES ($1, $2)
parameters  ["ada@example.com", "***REDACTED***"]
```

The column is read where an ORM writes it: a comparison either way round
(`=`, `<>`, `<`, `LIKE`, `ILIKE`, `NOT LIKE` …), `IN (…)`, `= ANY(…)`,
`BETWEEN … AND …`, `SET column = …` and an `INSERT`'s column list against its
`VALUES` rows, with a qualified name (`"public"."User"."email"`) read as its
last part and a cast (`$1::text`) allowed after the placeholder. A value after
`LIMIT` or `OFFSET` is a row count and is kept.

A placeholder no column is read beside — `crypt($1, …)`, `lower(password) =
$1`, `password = lower($1)`, `data->>'password' = $1`, `(email, password) =
($1, $2)`, `INSERT … SELECT $1`, an `INSERT` without a column list, `CASE …
THEN $2` — is masked whenever the statement mentions a name a term covers: an
identifier, quoted or not, or a key-like string literal such as `'password'`.
So is every value of a statement that cannot be read — placeholder styles
mixed, named ones (`:name`, `@name`), a quote left open, or longer than 64 KB —
when its text mentions such a name. Every value of a statement whose table —
the name after `FROM`, `JOIN`, `INTO` or `UPDATE` — a term covers is masked,
whatever the column is called: `"password_resets"."code" = $1`,
`INSERT INTO "user_secrets" ("kind", "value")`. A statement that mentions
none keeps its values, and a placeholder read beside a column follows that
column:

```text
UPDATE "user" SET "password" = crypt($1, gen_salt('bf')) WHERE "id" = $2
parameters  ["***REDACTED***", 7]
```

A MongoDB command document and the arguments Prisma's middleware recorded have
field names of their own, which are masked like any other.

Where a value must never be stored, do not rely on the statement being
readable: parameters are recorded only in `development`, `local` and `test` by
default — an unset `NODE_ENV` counts as `development` — and
`watchers.query.captureParameters: false` stops them everywhere. See
[Query Watcher: parameters](../watchers/query.md#parameters).

## What Masking Cannot Reach

Masking works from field names. Where a value carries no name of its own,
nothing here can decide about it, and these watchers record what they are shown:

| Watcher | Field | Why it cannot be masked |
| --- | --- | --- |
| Query | `query` and `parameters`, where parameters are recorded | A literal embedded in SQL text — `WHERE token = 'abc'` — is inside a string, not a named field; where parameters are not recorded, every literal is [replaced with `?`](../watchers/query.md#where-parameters-are-not-recorded). A parameter is masked by the column the statement binds it to — see [Query parameters](#query-parameters). |
| Command | positional arguments | `seed hunter2` marks nothing. Values passed to a **named flag** *are* masked: `--password hunter2` and `--token=abc` both lose their value and keep the flag. |
| Redis | command arguments | `SET session:1 <value>` is positional in the same way. |
| Cache | `value` | Seeing what was cached is the reason the watcher exists. |
| Mail | `text`, `html` | Free text. A token pasted into an email body reads like any other sentence. |
| Exception | `message` | Free text as well: an application that interpolates a token into an error message puts the value inside a sentence. Stack traces are handled separately by `stackTraceSanitization`. A database's own messages are the exception: where query parameters are not recorded, the value a failed query quotes — `Duplicate entry '…'`, `invalid input syntax for type integer: "…"`, `Key (email)=(…)`, the call a Prisma error prints — is [taken out](../watchers/query.md#where-parameters-are-not-recorded) of the exception, its cause, the failed request, every log line and the GraphQL errors as well as the query's entry; an application's own line is kept as it was. |

Three things do get masked wherever they appear, because their shape is
unambiguous:

- **Query strings inside URLs.** `GET /reset?token=abc` is masked in `url` as
  well as in `query`.
- **Credentials inside URLs.** `postgres://app:hunter2@db/orders` keeps the
  user and host and loses the password — in `url`, `connectionString`,
  `connectionUri` and `dsn`.
- **Credentials in a URL's path**, for the APIs that take one there. The
  segment holding the secret is masked and the rest of the path kept, in an
  outgoing call's `url` and `path` and a request's or exception's `url`:

  | API | Recorded as |
  | --- | --- |
  | Telegram Bot API | `/bot123456:***REDACTED***/sendMessage`, and `/file/bot123456:***REDACTED***/…` |
  | Slack incoming webhook | `/services/T…/B…/***REDACTED***` |
  | Discord webhook | `/api/webhooks/1234/***REDACTED***`, with or without `/v10` |

  Add your own with `sensitiveUrlPaths`: each pattern is matched against the
  path, without the query string, and every capture group is masked. The
  replacement is percent-encoded where a path cannot hold it.

  ```typescript
  NestLensModule.forRoot({
    security: {
      dataMasking: {
        // https://ci.example.com/hooks/<32 hex characters>
        sensitiveUrlPaths: [/\/hooks\/([a-f0-9]{32})/],
      },
    },
  });
  ```

Where a watcher in the table above would record something you cannot store,
turn it off, narrow it with `filter`, or add the field's exact name to
`sensitiveParams` — `query`, `message`, `key` — which masks the whole value:
see [What a Term Is Compared With](#what-a-term-is-compared-with).

The same applies to [alerting webhooks](../configuration/alerting): they are
sent the entry **after** masking, so a redacted field is redacted there too —
but an unmaskable value stays unmaskable on its way out.

## Global Security Configuration

The top-level `security` option configures the global `DataMaskerService`, which masks request headers, body/query parameters, and user fields across watchers. Anything you list here is **added** to the built-in defaults. To mask only what you name instead, see [Masking Only What You Name](#masking-only-what-you-name).

```typescript
NestLensModule.forRoot({
  security: {
    dataMasking: {
      // Additional headers to mask (merged with the 9 defaults)
      sensitiveHeaders: ['x-internal-token'],
      // Additional body/query params to mask (merged with defaults)
      sensitiveParams: ['otp', 'pin'],
      // Additional user object fields to mask (merged with defaults)
      sensitiveUserFields: ['mfaSecret'],
      // Replacement string. Default: '***REDACTED***'
      maskReplacement: '***REDACTED***',
      // Credentials in a URL path, added to Telegram, Slack and Discord's
      sensitiveUrlPaths: [/\/hooks\/([a-f0-9]{32})/],
    },

    // Stack trace handling: 'none' | 'partial' | 'full' — see Stack Traces below
    stackTraceSanitization: 'partial',
  },
})
```

### Stack Traces

`security.stackTraceSanitization` decides how much of a stack trace is stored:
an entry's `stack`, its `cause`'s, and that of any `Error` a payload carries.

| Value | What is stored |
| --- | --- |
| `'partial'` (default) | In production, the first ten lines, each absolute path replaced — `at handler (/srv/app/dist/orders.js:42:11)` reads `at handler (...)`, a bare `at /srv/app/main.js:10:5` reads `at ...`. Anywhere else, the whole stack. |
| `'none'` | The whole stack, in every environment. |
| `'full'` | No stack at all. |

Production is where the variable
[`authorization.environmentVariable`](../configuration/authorization.md#environmentvariable)
names (`NODE_ENV` by default) reads `production` — the variable query
parameters, query plans and request replay read. Before 0.21.1 `partial` read
`NODE_ENV` alone.

### Masking Only What You Name

Each of the three lists accepts `{ replace: [...] }` instead of an array. That
drops the built-in defaults for that list and masks exactly what is named:

```typescript
security: {
  dataMasking: {
    // 'pin' here is a map pin, not a credential — and the defaults redact it
    sensitiveParams: { replace: ['otp', 'iban'] },
  },
}
```

Written out rather than inferred, because the built-in list is what stops a
password reaching storage when nobody thought about it. An array adds; only
`{ replace: [...] }` takes away.

GraphQL variables and responses are masked by
[`watchers.graphql.sensitiveVariables`](../watchers/graphql#which-terms-apply),
which resolves `sensitiveParams` into its own list — so a term added here is
masked there too, and narrowing GraphQL alone is done there.

### Input limits on the dashboard API

The API caps what a query may ask for. These are fixed rather than configurable
— they are safety rails, not a knob:

| limit | value |
|---|---|
| values per filter (`methods`, `statuses`, `tags`, …) | 100 |
| search term length | 500 characters |
| tag name length | 100 characters |
| entries per page (`limit`) | 1000 |

Exceeding one of the first three is answered with `400` naming the parameter.
`limit` is clamped instead: `limit=5000` returns a page of 1000, and a value that
is not a number returns the default page of 50.

### How a Field Name Is Matched

A field is masked when its name **contains** one of the terms below, unless
what follows the term only describes the value. Case, underscores and dashes
are ignored, so `access_token`, `access-token` and `accessToken` are the same
name:

| Term | Masks | Leaves readable |
| --- | --- | --- |
| `token` | `token`, `accessToken`, `x-auth-token`, `apiTokens`, `token_2`, `accesstoken`, `tokenString`, `tokenJwt` | `tokenCount`, `token_separators`, `tokenizer`, `tokenExpiresAt` |
| `password` | `confirmPassword`, `passwordHash`, `passwordSalt`, `newpassword` | `passwordless`, `passwordPolicy`, `password_min_length` |
| `secret` | `clientSecret`, `stripeSecretKey`, `secretB64`, `secretary` | |
| `private_key` | `privateKey`, `privateKeyPem` | |

What may follow a term in a name left readable is one of these, and nothing
else: `separator(s)`, `izer(s)`, `count(s)`, `length`, `minlength`,
`maxlength`, `limit(s)`, `threshold`, `type(s)`, `expires`, `expiresat`,
`expiresin`, `expiry`, `ttl`, `policy`, `less`, `required`, `enabled`,
`strength`. Each says something about the value — how many, how long, when it
expires, what rule it follows — and no application stores the secret itself
under it. Anything else after the term masks, a word NestLens does not know
included: when unsure, a name is masked. A term also covers its plural, so
`token` masks `tokens` and `tokens_count` is left readable.

A term of four letters or more is found anywhere in a name. A shorter one —
`pin`, `ssn`, `cvv`, `cvc` — only where it starts or ends a word (`pinCode`,
`userpin`, `ssnlast4`, `cvvcode`): three letters turn up inside unrelated words,
`shipping`, `spinner` and `className`, far more often than they mark a field.
The price is a word that merely starts with one: `isPinned` is masked.

A term ending in `*` matches every name that starts with it — `internal*`
masks `internalNotes` and `internal_ref` — for when breadth is what you want.

The same rule decides every term in NestLens: `security.dataMasking`, the HTTP
client watcher's `sensitiveRequestParams` and `sensitiveResponseParams`, and
the GraphQL watcher's `sensitiveVariables`.

### What a Term Is Compared With

The rule, in one line: **a term masks your application's fields by what
they contain, and a field NestLens defines only when the term is its name.**

Your application's fields — those of a body, a query string, headers, route
parameters, a session, the signed-in user, a job's data and result, an event's
payload, a cached value, a model's data and `where`, a command's payload, a log
line's metadata, a gate's context, a view's locals, a notification's metadata,
GraphQL variables, responses and error `extensions`, a microservice message's
or a WebSocket message's data and response — are matched as described
above, at any depth: `password` masks `confirmPassword`.

The fields NestLens defines to describe an entry — `statusCode`, `duration`,
`method`, `path`, `url`, `name`, `status`, `type`, `level`, `message`,
`query`, a cache entry's `key`, an exception's `code`, and the rest of what
tags, stats, filters, grouping and alerting read — are masked only by a term
that names them exactly, compared the same way (case, underscores and dashes
ignored). So a word that happens to be inside one of them does not reach it,
and a term you wrote to hide one still does:

{/* snippet: skip */}

```typescript
security: {
  dataMasking: {
    sensitiveParams: ['code'],   // to hide one-time passwords
  },
}

// POST /auth/otp  { "phone": "+15550100", "code": "123456" }  ->  503
{
  statusCode: 503,                                       // `code` is in it, not its name: kept
  body: { phone: '+15550100', code: '***REDACTED***' },  // yours: masked
}

// sensitiveParams: ['message', 'query', 'key']
// a log line's message, a query's SQL and a cache key are masked whole
```

A structure NestLens builds — an exception's `request`, a GraphQL operation's
`errors` — is masked whole by a term that is its name. A term that covers its
name without being it still hides what is inside it, apart from NestLens's own
fields: under `error`, each GraphQL error keeps its `path` and `locations` and
loses its `message` and `extensions`; under `req*`, an exception's `request`
keeps its `method` and `url` and loses its `body`.

What an entry carries on your application's behalf is matched by name as any
other field, its own name included:

| Entry | Containers |
| --- | --- |
| Request | `query`, `params`, `headers`, `body`, `ip`, `userAgent`, `responseBody`, `responseHeaders`, `user`, `session` |
| HTTP client | `requestHeaders`, `requestBody`, `responseHeaders`, `responseBody`, `error` |
| GraphQL | `variables`, `responseData`, `ip`, `userAgent`, `headers`, `user`, and each error's `message` and `extensions` |
| Query | `parameters`, `connection`, `error` |
| Exception | the `body` of its `request`, the `data` of its `origin` |
| Log | `metadata` |
| Cache | `value` |
| Event | `payload` |
| Job | `data`, `result`, `error` |
| Schedule | `error` |
| Mail | `to`, `cc`, `bcc`, `from`, `subject`, `text`, `html`, `error` |
| Redis | `args`, `keyPattern`, `result`, `error` |
| Model | `data`, `where`, `error` |
| Notification | `recipient`, `title`, `message`, `metadata`, `error` |
| View | `locals`, `error` |
| Command | `payload`, `result`, `metadata`, `error` |
| Gate | `userId`, `reason`, `context` |
| Batch | `errors` |
| Dump | `source`, `destination`, `error` |
| Message | `data`, `response`, `error`, and in its `context` the `key`, the `headers` and the `remoteAddress` |
| WebSocket | `ip`, `data`, `response`, `error` |

So a term such as `data` still masks a job's data whole, and
`headers.authorization` and `body.password` are masked as before.

Three values are read from a request header and recorded in a field of their
own, whatever `captureHeaders` says, and each is masked wherever that header
is — by a `sensitiveHeaders` term (on GraphQL entries, the watcher's own
`sensitiveHeaders` too) or a body and query term covering the header's name —
as well as by its own rule:

| Field | Entries | Header |
| --- | --- | --- |
| `hostname` | Request | `host` |
| `userAgent` | Request, GraphQL | `user-agent` |
| `ip` | Request, GraphQL | `x-forwarded-for` |

`ip` follows `x-forwarded-for` whether or not a request's address came from it
(the header is read only behind a trusted proxy): any term covering that name,
`forwarded` or `for` included, masks it, and a term for `x-real-ip` leaves it. A header term is the
precise way to hide these, as it reaches header names and these fields only;
see [Client address and user agent](../watchers/request.md#client-address-and-user-agent).
A WebSocket's `ip` and a message's `remoteAddress` come from the socket and
follow no header.

Two rules apply to NestLens's fields all the same: a URL still has its query
string and its credentials masked (`url`, `path`), and an object found where
NestLens records a string is masked as data. A top-level key no entry type
defines — one a custom integration passed to `collect()` — is treated as data.

What NestLens writes inside a container follows the same rule: a failed
request's `responseBody.name` (the exception's type) and the
`{ _truncated, _size }` (or `_reason`) that stands in for a value too large or
too deep to record are masked only by a term that names them; the failed
request's `responseBody.error`, the exception's message, is matched as data.
The same names in what your application sent are yours, and matched as any
other.

### Default Masked Body/Query Parameters

A field is masked when any of these covers its name
([how a name is matched](#how-a-field-name-is-matched)):

- `password`
- `passwd`
- `secret`
- `token`
- `authorization`
- `api_key`
- `apikey`
- `api-key`
- `access_token`
- `refresh_token`
- `auth_token`
- `credit_card`
- `creditcard`
- `card_number`
- `cvv`
- `cvc`
- `ssn`
- `social_security`
- `private_key`
- `privatekey`
- `cookie` — since 0.21.1; `cookiePolicy` and other descriptive names stay
  readable

### Default Masked User Fields

`sensitiveUserFields` applies to the signed-in user as NestLens records it — a
request's and a GraphQL operation's `user`, a gate check's `userId`, and the
`userEmail`, `userName` and `userRoles` it puts in its `context` — at any depth, on top of the
body and query terms. A field there is masked when any of these, or any term
you add, covers its name:

- `password`
- `passwordHash`
- `password_hash`
- `hashedPassword`
- `token`
- `apiKey`
- `api_key`
- `secret`

{/* snippet: skip */}

```typescript
security: {
  dataMasking: {
    sensitiveUserFields: ['email', 'phone'],
  },
}

// request.user, as recorded
{ id: 7, name: 'Ada', email: '***REDACTED***' }
```

They apply to the user only: `sensitiveUserFields: ['phone']` leaves a `phone`
in a request body alone; name it in `sensitiveParams` to mask it there.

The `USER:<id>` tag on a request or an operation is made from the user's `id`
**as stored**. A term that masks the id — `id` in `sensitiveParams` or
`sensitiveUserFields` — therefore tags every signed-in request
`USER:***REDACTED***`: the id is hidden from the tag as well, which is what
the term asks for, and the tag no longer tells users apart.

> **Note:** These defaults belong to the global `DataMaskerService`, which masks
> every payload on its way to storage — model entities included. The Redis
> watcher is the one with a list of its own: see
> [Redis Data Masking](#redis-data-masking).

## Custom Masking

Extend masking to protect additional sensitive data.

### Custom Sensitive Headers

Add custom headers to mask:

```typescript
NestLensModule.forRoot({
  watchers: {
    httpClient: {
      sensitiveHeaders: [
        'authorization',
        'x-api-key',
        'x-custom-token',      // Add custom header
        'x-internal-secret',   // Add another
      ],
    },
  },
})
```

### Custom Request Parameters

Mask specific request body parameters:

```typescript
NestLensModule.forRoot({
  watchers: {
    httpClient: {
      sensitiveRequestParams: [
        'password',
        'credit_card',
        'ssn',
        'api_secret',
      ],
    },
  },
})
```

### Custom Response Parameters

Mask response data:

```typescript
NestLensModule.forRoot({
  watchers: {
    httpClient: {
      sensitiveResponseParams: [
        'access_token',
        'refresh_token',
        'api_key',
        'secret',
      ],
    },
  },
})
```

## Entry Filtering for Sensitive Data

Use the filter function to prevent sensitive data from being stored.

### Filter by Route

Don't track sensitive endpoints:

```typescript
NestLensModule.forRoot({
  filter: (entry) => {
    if (entry.type === 'request') {
      // Don't track auth endpoints
      if (entry.payload.path.startsWith('/auth/')) {
        return false;
      }

      // Don't track password reset
      if (entry.payload.path.includes('/reset-password')) {
        return false;
      }
    }

    return true;
  },
})
```

### Filter by Content

Remove entries with sensitive data:

```typescript
NestLensModule.forRoot({
  filter: (entry) => {
    // Don't store logs containing passwords
    if (entry.type === 'log') {
      const message = entry.payload.message.toLowerCase();
      if (message.includes('password') || message.includes('secret')) {
        return false;
      }
    }

    return true;
  },
})
```

### Custom Masking in Filter

Mask data before storage:

```typescript
NestLensModule.forRoot({
  filter: (entry) => {
    if (entry.type === 'request' && typeof entry.payload.body === 'object' && entry.payload.body) {
      // Mask sensitive body fields
      const body: Record<string, unknown> = { ...entry.payload.body };

      if (body.password) body.password = '********';
      if (body.credit_card) body.credit_card = '********';

      entry.payload.body = body;
    }

    return true;
  },
})
```

## Request Body Masking

Control what request body data is captured.

### Disable Body Capture

Don't capture request bodies at all:

```typescript
NestLensModule.forRoot({
  watchers: {
    request: {
      captureBody: false,  // Never capture request bodies
    },
  },
})
```

### Limit Body Size

Prevent large payloads from being stored:

```typescript
NestLensModule.forRoot({
  watchers: {
    request: {
      maxBodySize: 1024,  // 1KB limit
    },
  },
})
```

Bodies exceeding this size are truncated:

{/* snippet: skip */}

```typescript
{
  payload: {
    body: {
      _truncated: true,
      _size: 524288  // 512KB actual size
    }
  }
}
```

## Response Body Masking

Control response data capture.

### Disable Response Capture

```typescript
NestLensModule.forRoot({
  watchers: {
    request: {
      captureResponse: false,  // Never capture responses
    },
    httpClient: {
      captureResponseBody: false,  // No outbound response bodies
    },
  },
})
```

### Selective Response Capture

Capture only specific status codes:

```typescript
NestLensModule.forRoot({
  filter: (entry) => {
    if (entry.type === 'request') {
      // Only capture error responses
      if (entry.payload.statusCode < 400) {
        delete entry.payload.responseBody;
      }
    }
    return true;
  },
})
```

## Production Security

### Recommended Production Config

```typescript
NestLensModule.forRoot({
  // Disable in production (safest)
  enabled: process.env.NODE_ENV !== 'production',

  // OR if enabled in production:
  watchers: {
    request: {
      captureBody: false,           // Don't capture request bodies
      captureResponse: false,        // Don't capture responses
      captureSession: false,         // Don't capture sessions
    },
    httpClient: {
      captureRequestBody: false,     // No outbound request bodies
      captureResponseBody: false,    // No outbound responses
      sensitiveHeaders: [            // Mask all auth headers
        'authorization',
        'x-api-key',
        'cookie',
      ],
    },
    model: {
      captureData: false,            // Never capture entity data
    },
  },

  filter: (entry) => {
    // Don't track auth endpoints
    if (entry.type === 'request' &&
        entry.payload.path.startsWith('/auth/')) {
      return false;
    }
    return true;
  },
})
```

## Compliance Considerations

### GDPR Compliance

Protect personal data:

```typescript
NestLensModule.forRoot({
  watchers: {
    model: {
      captureData: false,  // Don't store personal data
    },
  },

  filter: (entry) => {
    // Mask email addresses
    if (entry.type === 'log') {
      entry.payload.message = entry.payload.message.replace(
        /[a-zA-Z0-9._%+-]+@[a-zA-Z0-9.-]+\.[a-zA-Z]{2,}/g,
        '***EMAIL***'
      );
    }
    return true;
  },
})
```

### PCI DSS Compliance

Never store credit card data:

```typescript
NestLensModule.forRoot({
  filter: (entry) => {
    const json = JSON.stringify(entry);

    // Detect credit card patterns (simple example)
    const cardPattern = /\b\d{4}[\s-]?\d{4}[\s-]?\d{4}[\s-]?\d{4}\b/;

    if (cardPattern.test(json)) {
      // Don't store entries with potential card numbers
      return false;
    }

    return true;
  },
})
```

### HIPAA Compliance

Protect health information:

```typescript
NestLensModule.forRoot({
  watchers: {
    request: {
      captureBody: false,
      captureResponse: false,
    },
  },

  filter: (entry) => {
    // Don't track medical endpoints
    if (entry.type === 'request') {
      const medicalPaths = ['/patient/', '/medical/', '/health/'];
      if (medicalPaths.some(path => entry.payload.path.includes(path))) {
        return false;
      }
    }
    return true;
  },
})
```

## Verification

### Audit Captured Data

Regularly review what's being stored:

1. **Check Dashboard** - Review entries for sensitive data
2. **Export Data** - Download entries and inspect
3. **Database Inspection** - Query storage directly

```sql
-- SQLite example
SELECT type, payload FROM entries
WHERE payload LIKE '%password%'
   OR payload LIKE '%token%'
   OR payload LIKE '%secret%';
```

### Test Masking

Verify masking is working:

```bash
# Make request with auth
curl -H "Authorization: Bearer secret-token" \
     http://localhost:3000/api/users

# Check dashboard
# Authorization header should show: ***REDACTED***
```

## Best Practices

### 1. Default to Minimal Capture

Start with minimal data capture:

```typescript
NestLensModule.forRoot({
  watchers: {
    request: {
      captureBody: false,
      captureResponse: false,
    },
  },
})
```

Enable only what you need for debugging.

### 2. Use Filtering Liberally

Filter out sensitive routes:

```typescript
filter: (entry) => {
  const sensitivePaths = [
    '/auth/',
    '/login',
    '/password',
    '/payment/',
  ];

  if (entry.type === 'request') {
    return !sensitivePaths.some(path =>
      entry.payload.path.includes(path)
    );
  }

  return true;
}
```

### 3. Regular Security Audits

Schedule reviews:
- Monthly data audit
- Quarterly security review
- After any configuration changes

### 4. Educate Team

Ensure developers know:
- What data is being captured
- How to add custom masking
- When to disable tracking

### 5. Document Sensitive Patterns

Keep a list of what's considered sensitive in your app:

```typescript
// sensitive-patterns.ts
export const SENSITIVE_HEADERS = [
  'authorization',
  'x-api-key',
  'x-custom-auth',
];

export const SENSITIVE_PATHS = [
  '/auth/',
  '/payment/',
  '/admin/secrets/',
];

export const SENSITIVE_FIELDS = [
  'password',
  'creditCard',
  'ssn',
];
```

## Next Steps

- Configure [Access Control](./access-control.md)
- Set up [IP Whitelisting](./ip-whitelisting.md)
- Review [Production Usage](./production-usage.md)
