import { AsyncLocalStorage } from 'node:async_hooks';
import { subscribe, unsubscribe } from 'node:diagnostics_channel';
import { performance } from 'node:perf_hooks';
import { currentRequestId } from '../core/request-context';
import { isUnrecorded, isUnrecordedRequest } from '../core/unrecorded-calls';
import { BoundedBody, HeaderMap } from './http-client-body';

/** One outgoing call, as the channels described it. */
export interface ChannelCall {
  method: string;
  url: string;
  requestHeaders: HeaderMap;
  requestBody?: BoundedBody;
  statusCode?: number;
  responseHeaders?: HeaderMap;
  responseBody?: BoundedBody;
  /** Milliseconds from the request being made to the response being read, or failing. */
  duration: number;
  error?: string;
  /** The request the code that made the call was serving. */
  requestId?: string;
}

/** Told where a call that is left to someone else redirects, so its next hop can be left too. */
export type RedirectListener = (location: string) => void;

export interface ChannelCallSink {
  /**
   * Asked when a call starts: `true` to record it, `false` to keep nothing
   * about it, or a listener to keep nothing but where it redirects.
   */
  accepts(method: string, url: string): boolean | RedirectListener;
  /** Bytes of each body to keep, or `undefined` to keep none. */
  readonly requestBodyLimit: number | undefined;
  readonly responseBodyLimit: number | undefined;
  record(call: ChannelCall): void;
}

interface InFlight {
  call: ChannelCall;
  startedAt: number;
  done: boolean;
  /**
   * Runs a function in the async context the call was made in.
   *
   * undici publishes the end of a response from the socket's context, and a
   * pooled keep-alive socket belongs to whichever call opened it; recorded
   * there, a call took that caller's trace and request.
   */
  inCallerContext: <R>(fn: () => R) => R;
}

/** The parts of undici's request object this reads. */
interface UndiciRequest {
  method?: string;
  origin?: string | URL;
  path?: string;
  headers?: unknown;
}

interface UndiciResponse {
  statusCode?: number;
  headers?: unknown;
}

/** The parts of `http.ClientRequest` and `http.IncomingMessage` this reads. */
interface NodeRequest {
  agent?: unknown;
  method?: string;
  protocol?: string;
  host?: string;
  path?: string;
  getHeader?(name: string): unknown;
  getHeaders?(): Record<string, unknown>;
}

interface NodeResponse {
  statusCode?: number;
  headers?: Record<string, unknown>;
  complete?: boolean;
  once?(event: 'end' | 'close', listener: () => void): unknown;
}

const asText = (value: unknown): string | undefined => {
  if (typeof value === 'string') return value;
  if (typeof value === 'number' || typeof value === 'boolean') return String(value);
  if (Buffer.isBuffer(value)) return value.toString('latin1');
  // A view over the same memory: `Buffer.from(uint8Array)` would copy it.
  if (value instanceof Uint8Array) {
    return Buffer.from(value.buffer, value.byteOffset, value.byteLength).toString('latin1');
  }
  return undefined;
};

const addHeader = (headers: HeaderMap, name: unknown, value: unknown): void => {
  const key = asText(name)?.toLowerCase();
  if (!key) return;

  const values = (Array.isArray(value) ? value : [value])
    .map(asText)
    .filter((text): text is string => text !== undefined);
  if (values.length === 0) return;

  const existing = headers[key];
  const merged = existing === undefined ? values : [...[existing].flat(), ...values];
  headers[key] = merged.length === 1 ? merged[0] : merged;
};

/**
 * Headers in any of the forms undici has published them in: a flat
 * `[name, value, …]` array of strings or buffers (undici 6 and later), or one
 * `name: value\r\n` string (undici 5, which an application can still install).
 */
const undiciHeaders = (raw: unknown): HeaderMap => {
  const headers: HeaderMap = {};

  if (Array.isArray(raw)) {
    for (let index = 0; index + 1 < raw.length; index += 2) {
      addHeader(headers, raw[index], raw[index + 1]);
    }
  } else if (typeof raw === 'string') {
    for (const line of raw.split('\r\n')) {
      const colon = line.indexOf(':');
      if (colon > 0) addHeader(headers, line.slice(0, colon).trim(), line.slice(colon + 1).trim());
    }
  }

  return headers;
};

const objectHeaders = (raw: Record<string, unknown> | undefined): HeaderMap => {
  const headers: HeaderMap = {};
  for (const [name, value] of Object.entries(raw ?? {})) addHeader(headers, name, value);
  return headers;
};

const nodeRequestUrl = (request: NodeRequest): string => {
  const path = request.path ?? '/';
  // Through a forward proxy the path is the whole URL.
  if (/^[a-z][a-z0-9+.-]*:\/\//i.test(path)) return path;

  const host = asText(request.getHeader?.('host')) ?? request.host ?? 'localhost';
  return `${request.protocol ?? 'http:'}//${host}${path}`;
};

const REDIRECTS = new Set([301, 302, 303, 307, 308]);

const messageOf = (error: unknown): string =>
  error instanceof Error ? error.message : String(error ?? 'Request failed');

/**
 * Records outgoing calls from Node's diagnostics channels, until the returned
 * function is called.
 *
 * Two families, both Stability 1 (Experimental) in Node's documentation:
 *
 * - undici, which the global `fetch` runs on: `undici:request:create`,
 *   `:headers`, `:trailers` (the response read to its end), `:error`, and —
 *   from undici 7, Node 24 — `:bodyChunkSent` and `:bodyChunkReceived`.
 * - `node:http` and `node:https`: `http.client.request.start`,
 *   `http.client.response.finish` and `http.client.request.error`. They carry
 *   no body.
 *
 * Subscribing to a channel nothing publishes on is not an error, so on a Node
 * that lacks one — the body channels on Node 22 — the rest still records and
 * that part is simply absent. Nothing is patched: the channels are how Node
 * and undici offer this, and unsubscribing is the whole of giving it back.
 *
 * A subscriber that throws has its error rethrown on the next tick, where it
 * is an uncaught exception, so every handler here is guarded: a fault in
 * recording costs the entry, never the application.
 */
export const subscribeToOutgoingCalls = (
  sink: ChannelCallSink,
  onFault: (error: unknown) => void,
): (() => void) => {
  const inFlight = new WeakMap<object, InFlight>();
  const leftAlone = new WeakMap<object, { url: string; onRedirect: RedirectListener }>();

  const begin = (key: object, method: string, url: string, requestHeaders: HeaderMap): void => {
    if (isUnrecorded()) return;

    const verdict = sink.accepts(method, url);
    if (typeof verdict === 'function') {
      leftAlone.set(key, { url, onRedirect: verdict });
      return;
    }
    if (!verdict) return;

    inFlight.set(key, {
      startedAt: performance.now(),
      done: false,
      inCallerContext: AsyncLocalStorage.snapshot(),
      call: {
        method,
        url,
        requestHeaders,
        requestBody:
          sink.requestBodyLimit === undefined ? undefined : new BoundedBody(sink.requestBodyLimit),
        responseBody:
          sink.responseBodyLimit === undefined
            ? undefined
            : new BoundedBody(sink.responseBodyLimit),
        duration: 0,
        requestId: currentRequestId(),
      },
    });
  };

  /** For a call left alone: where its answer sends the client next, if anywhere. */
  const followed = (key: object, statusCode: number | undefined, headers: HeaderMap): boolean => {
    const left = leftAlone.get(key);
    if (!left) return false;

    leftAlone.delete(key);
    const location = headers.location;
    if (statusCode === undefined || !REDIRECTS.has(statusCode) || typeof location !== 'string') {
      return true;
    }
    try {
      left.onRedirect(new URL(location, left.url).href);
    } catch {
      // A location no client could follow is followed by none.
    }
    return true;
  };

  const finish = (key: object, error?: unknown): void => {
    const state = inFlight.get(key);
    if (!state || state.done) return;

    state.done = true;
    inFlight.delete(key);
    state.call.duration = Math.round(performance.now() - state.startedAt);
    if (error !== undefined) state.call.error = messageOf(error);
    state.inCallerContext(() => sink.record(state.call));
  };

  const guarded =
    <M>(handle: (message: M) => void) =>
    (message?: unknown): void => {
      try {
        handle(message as M);
      } catch (error) {
        onFault(error);
      }
    };

  const handlers: Record<string, (message: unknown) => void> = {
    'undici:request:create': guarded<{ request: UndiciRequest }>(({ request }) => {
      const origin = String(request.origin ?? '').replace(/\/+$/, '');
      begin(
        request,
        (request.method ?? 'GET').toUpperCase(),
        `${origin}${request.path ?? '/'}`,
        undiciHeaders(request.headers),
      );
    }),
    'undici:request:bodyChunkSent': guarded<{ request: object; chunk: Uint8Array | string }>(
      ({ request, chunk }) => inFlight.get(request)?.call.requestBody?.add(chunk),
    ),
    'undici:request:headers': guarded<{ request: object; response: UndiciResponse }>(
      ({ request, response }) => {
        const headers = undiciHeaders(response.headers);
        if (followed(request, response.statusCode, headers)) return;

        const state = inFlight.get(request);
        if (!state) return;
        state.call.statusCode = response.statusCode;
        state.call.responseHeaders = headers;
      },
    ),
    'undici:request:bodyChunkReceived': guarded<{ request: object; chunk: Uint8Array | string }>(
      ({ request, chunk }) => inFlight.get(request)?.call.responseBody?.add(chunk),
    ),
    'undici:request:trailers': guarded<{ request: object }>(({ request }) => finish(request)),
    'undici:request:error': guarded<{ request: object; error: unknown }>(({ request, error }) =>
      finish(request, error),
    ),
    'http.client.request.start': guarded<{ request: NodeRequest }>(({ request }) => {
      if (isUnrecordedRequest(request)) return;
      begin(
        request,
        (request.method ?? 'GET').toUpperCase(),
        nodeRequestUrl(request),
        objectHeaders(request.getHeaders?.()),
      );
    }),
    'http.client.response.finish': guarded<{ request: object; response: NodeResponse }>(
      ({ request, response }) => {
        const headers = objectHeaders(response.headers);
        if (followed(request, response.statusCode, headers)) return;

        const state = inFlight.get(request);
        if (!state) return;
        state.call.statusCode = response.statusCode;
        state.call.responseHeaders = headers;

        // Published when the response's head has arrived; the call is over
        // when its body has been read, or the connection under it has gone.
        if (response.complete || !response.once) {
          finish(request);
          return;
        }
        response.once(
          'end',
          guarded(() => finish(request)),
        );
        response.once(
          'close',
          guarded(() =>
            finish(request, response.complete ? undefined : new Error('Response aborted')),
          ),
        );
      },
    ),
    'http.client.request.error': guarded<{ request: object; error: unknown }>(
      ({ request, error }) => finish(request, error),
    ),
  };

  for (const [name, handler] of Object.entries(handlers)) subscribe(name, handler);

  return () => {
    for (const [name, handler] of Object.entries(handlers)) unsubscribe(name, handler);
  };
};
