---
sidebar_position: 6
---

# Request Replay

A recorded request's page has a **Replay** button. It opens an editor filled in
with the request as NestLens recorded it — method, path and query, headers and
body — and sends what you edited through your application again, once you have
confirmed. The answer is shown next to the editor, and the replayed request is
recorded like any other, tagged `REPLAY` and linked to the one it came from.

Replay is **off by default**. A replay runs your application's code a second
time, with every side effect that code has: a row written, a card charged, an
email sent. Switching it on is a decision you write down.

## Switching it on

```typescript
NestLensModule.forRoot({
  replay: { enabled: true },
})
```

The startup line then says `request replay on`. With it off, the button
explains why it is unavailable, and the API answers
`403 ERR_REPLAY_DISABLED` with the setting to write.

| Option | Default | |
|---|---|---|
| `enabled` | `false` | Turns replay on. |
| `allowedEnvironments` | `['development', 'local', 'test']` | Where it may run, read from the variable `authorization.environmentVariable` names (`NODE_ENV` by default). `null` allows every environment. |
| `timeoutMs` | `30000` | How long a replay waits for the answer, at most `120000`. |

### In production

`replay.enabled` is not enough there. A dashboard you allowed in production
with `authorization.allowedEnvironments` still refuses to replay until the
environment is named for replay as well:

```typescript
NestLensModule.forRoot({
  authorization: { allowedEnvironments: ['production'], canAccess: isAdmin },
  replay: { enabled: true, allowedEnvironments: ['production'] },
})
```

Query plans are gated the same way, with `watchers.query.explain.allowedEnvironments`;
they are on by default where they are allowed, and replay is not.

Think twice before writing that. Everything [the production guide](../security/production-usage.md)
says about who can reach the dashboard now applies to who can make your
application do things, not only to who can read what it did.

## What is sent

What the editor holds when you press **Send**, and nothing else.

- **Masked values are never sent as if they were real.** A recorded request's
  `Authorization`, `Cookie`, passwords and tokens are stored masked —
  `***REDACTED***`, or `***` for a header the request watcher masked itself
  before 0.21.0 ([data masking](../security/data-masking.md)). Sent as they are, they would
  replay a request your application never received, typically an
  unauthenticated one, and the answer would read as the original's. The editor
  marks each one; type the real value or remove the header. The API refuses a
  draft that still holds one with `422 ERR_REPLAY_UNRESOLVED` and names where.
- **A body NestLens did not keep is not replayed.** A body over the capture
  limit is stored as its size, and the editor starts empty with a note saying
  so. Sent as it is, that note is refused as well.
- **Your own credentials are not added.** The cookies and `Authorization` your
  browser sends to the dashboard stay with the dashboard; the replay carries only
  the headers in the editor.
- **No client address.** The replayed request reaches your application with no
  remote address (`req.ip` is `undefined`), because it did not come from the
  network. Code that requires one sees a request without it.

## The security model

A replay endpoint is easy to get wrong in a way that hurts: an endpoint that
sends a request somewhere is a request forgery waiting for a URL. Replay is
built so that it has nowhere to send one.

### It reaches this application only

There is no host, port, scheme or URL anywhere in a replay. NestLens opens a
pipe in process, hands one end to your application's own HTTP server as a new
connection, and writes the request into the other end. Nothing is resolved and
nothing is connected to, so an SSRF has no network to reach. With
[the dashboard on a listener of its own](../security/network-isolation.md), the
replay still goes to the application, never to the dashboard's listener.

What you edit is a **path on this application**. It is refused, not repaired,
when it is:

- an absolute URL (`http://…`, `file:…`) or one that starts like a URL with a
  host of its own (`//evil.example`, `/\evil.example`);
- a `.` or `..` segment, written plainly or percent-encoded (`%2e%2e`), or an
  encoded `/`, `\` or NUL (`%2f`, `%5c`, `%00`);
- a space, a line break, a character outside ASCII or a fragment, or anything a
  URL parser would rewrite: what is sent is exactly what you read;
- one of NestLens's own routes — the dashboard, its API, its stream — also when
  it is percent-encoded, because Fastify decodes a path before it routes it.

A redirect is shown, never followed: a `302` is the answer you get, `Location`
and all.

### Headers that steer the connection are not sent

The replay has a connection of its own, framed by NestLens, so the headers
about a connection describe nothing and some are how requests are smuggled.
These are taken out, and the result lists each one with the reason:

| Header | Why |
|---|---|
| `Host` | Set from the recorded request, never from the editor |
| `Connection`, `Keep-Alive`, `Transfer-Encoding`, `TE`, `Trailer`, `HTTP2-Settings`, `Proxy-*`, and any header `Connection` names | Hop-by-hop (RFC 9110 §7.6.1) |
| `Content-Length` | Computed from the body that is sent |
| `Upgrade` | A replay is one request and one answer, never a WebSocket |
| `Expect` | Nothing waits for an interim answer |
| `Forwarded`, `X-Forwarded-*`, `X-Real-IP` | An application that trusts its proxy would believe them |
| `Accept-Encoding` | The answer has to arrive readable to be shown and masked |

A header name has to be a token, and a value cannot hold a line break or a
control character.

### Who may send one

- **The API's guard.** `POST …/api/replay` sits behind the same
  [authorization](../configuration/authorization.md) as everything else:
  environment, IP whitelist, `canAccess`, roles and the rate limit.
- **The dashboard itself, not a page somewhere else.** A guard that passes a
  browser on its own — an IP whitelist of `127.0.0.1`, a `canAccess` reading a
  session cookie — would let another site's page make that browser send a
  replay. So this endpoint also requires `Content-Type: application/json` (a
  form or `text/plain` is answered `415`), refuses a `Sec-Fetch-Site` other than
  `same-origin` or `none`, and, from a browser that does not send that, an
  `Origin` other than the dashboard's own host, `null` included. A caller that
  sends neither header is not a browser — `curl`, a script, the MCP server —
  and the guard above is what decides about it.
- **Agents, only when you say so.** The `replay_request` tool is marked as a
  change that cannot be undone, so [nestlens-mcp](../integrations/mcp.md)
  lists it disabled unless it was started with `--allow-write`, and its
  description asks the agent to run it only when you asked for that request to
  be sent again.

Four replays may run at once; a fifth is answered `429`. Each one is logged
through Nest's logger, under `NestLens`, with the entry it came from, its
method, its path (masked) and the status it got.

### What it shows

The answer's headers and body are masked by the same rules as a recorded
entry's, so a replay is not a way to read a token the stored entry hides. A
body over 64 KiB is not shown at all — only its size — because it can be
neither masked whole nor read whole; NestLens stops reading at that point
rather than waiting for a stream that does not end. A body that is not text is
reported as binary.

## Limits

| | |
|---|---|
| Path | 2048 characters |
| Headers | 100, each value up to 8 KiB |
| Body | 64 KiB of text (and the application's own body-parser limit on the replay call itself) |
| Answer shown | 64 KiB |
| At once | 4 |
| Waiting | `timeoutMs`, default 30 s |

A replay that times out only stops waiting: your handler carries on and its
side effects happen anyway.

## What it does not do

- It does not reproduce the original request. Masked values are gone by design,
  and the application's state has moved on since.
- It does not replay anything but an HTTP request: not a GraphQL subscription,
  a WebSocket, a job, an event or a scheduled task. A GraphQL operation sent
  over HTTP is an HTTP request, and replays as one.
- It does not replay into an HTTPS or HTTP/2 server. The request is handed to
  the server in process as a plain HTTP connection, which those servers do not
  take; the API answers `503 ERR_REPLAY_UNAVAILABLE`.
- It does not reach NestLens itself, another application, or any host at all.
  A path under NestLens's mount or its `__nestlens__` API is refused in any
  letter case and percent-encoded, as Express routes `/NESTLENS/...` to
  NestLens too.

## The recorded replay

The replayed request is an ordinary request entry, recorded by the request
watcher with its queries, logs and outgoing calls, plus:

- the tag `REPLAY`, so `tags=REPLAY` lists every replay;
- `payload.replayOf`, the id of the entry it was sent from; its page links
  back.

The replay's own call into the application is not listed on the HTTP client
tab; the outgoing calls your application makes while handling it are.

## Errors

| Status | Code | Meaning |
|---|---|---|
| `400` | `ERR_BAD_REQUEST`, `ERR_VALIDATION` | The method, a size limit, the path or a header was refused; the message says which |
| `403` | `ERR_REPLAY_DISABLED` | Replay is off, or not allowed in this environment |
| `403` | `ERR_FORBIDDEN` | The guard refused, or the call came from another site |
| `404` | `ERR_ENTRY_NOT_FOUND` | The entry is no longer stored |
| `415` | `ERR_UNSUPPORTED_MEDIA_TYPE` | The call was not sent as JSON |
| `422` | `ERR_REPLAY_UNRESOLVED` | A masked value, or the size note of a body NestLens did not keep, is still in the draft |
| `429` | `ERR_RATE_LIMITED` | Four replays are already running |
| `502` | `ERR_REPLAY_FAILED` | The request failed before it was answered |
| `503` | `ERR_REPLAY_UNAVAILABLE` | The application serves HTTPS or HTTP/2, or has no HTTP server |
| `504` | `ERR_REPLAY_TIMEOUT` | No answer within `timeoutMs` |

`GET …/api/replay/status` says whether replay is on, why, the masks a draft is
checked for and these limits. The dashboard reads it to decide what the button
does.
