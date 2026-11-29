import { isNestLensRequest } from '../../api/route-path';

/** The methods a replay may use: the ones an application's routes answer. */
export const REPLAY_METHODS = ['GET', 'HEAD', 'POST', 'PUT', 'PATCH', 'DELETE', 'OPTIONS'] as const;

export type ReplayMethod = (typeof REPLAY_METHODS)[number];

/**
 * How much a replay may carry, and how much of its answer is shown.
 *
 * The body matches the request watcher's default capture limit: a body larger
 * than that was never recorded whole, so there is nothing larger to replay.
 */
export const REPLAY_LIMITS = {
  pathLength: 2048,
  headers: 100,
  headerNameLength: 256,
  headerValueLength: 8 * 1024,
  bodyLength: 64 * 1024,
  responseBytes: 64 * 1024,
  concurrent: 4,
  defaultTimeoutMs: 30_000,
  maxTimeoutMs: 120_000,
} as const;

/** Why a header the caller wrote was not sent. */
export interface StrippedHeader {
  name: string;
  reason: string;
}

export interface PreparedHeaders {
  /** Lower-cased names, in the order written; a repeated name keeps every value. */
  headers: Array<[string, string]>;
  stripped: StrippedHeader[];
}

/** A refusal the caller can fix, with the sentence that says how. */
export class ReplayInputError extends Error {
  constructor(message: string) {
    super(message);
    this.name = 'ReplayInputError';
  }
}

const HOP_BY_HOP =
  'is about the connection, not the request (RFC 9110 §7.6.1); the replay has a connection of its own';

/**
 * Headers the caller may write and the replay never sends.
 *
 * - The connection's own headers: the replay is handed to the server on a
 *   connection NestLens opens and frames itself, so none of them describes it,
 *   and a `Transfer-Encoding` or `Content-Length` that disagrees with the body
 *   is how a request is smuggled.
 * - `Host`: set from the recorded request, never from the caller.
 * - The forwarding headers: an application that trusts its proxy would believe
 *   the address or host written in them, and the dashboard's user is not that
 *   proxy.
 * - `Accept-Encoding`: the answer has to be readable to be shown and masked.
 */
const STRIPPED: ReadonlyMap<string, string> = new Map([
  ['host', 'is set from the recorded request, never from the editor'],
  ['connection', HOP_BY_HOP],
  ['keep-alive', HOP_BY_HOP],
  ['transfer-encoding', HOP_BY_HOP],
  ['te', HOP_BY_HOP],
  ['trailer', HOP_BY_HOP],
  ['upgrade', 'would switch protocols; a replay is one HTTP request and answer'],
  ['expect', 'would hold the body back for an interim answer the replay does not wait for'],
  ['content-length', 'is computed from the body that is sent'],
  ['http2-settings', HOP_BY_HOP],
  ['forwarded', 'would let the application believe a proxy said it'],
  ['x-forwarded-for', 'would let the application believe a proxy said it'],
  ['x-forwarded-host', 'would let the application believe a proxy said it'],
  ['x-forwarded-proto', 'would let the application believe a proxy said it'],
  ['x-forwarded-port', 'would let the application believe a proxy said it'],
  ['x-forwarded-prefix', 'would let the application believe a proxy said it'],
  ['x-real-ip', 'would let the application believe a proxy said it'],
  ['accept-encoding', 'is left out so the answer arrives readable, to be shown and masked'],
]);

/** RFC 9110 §5.6.2: a header name is a token. */
const TOKEN = /^[!#$%&'*+.^_`|~0-9A-Za-z-]+$/;

/** A field value: visible ASCII, spaces, tabs and obs-text, and nothing that ends a line. */
const FIELD_VALUE = /^[\t\x20-\x7e\x80-\xff]*$/;

/**
 * Reads `Name: value` lines into headers to send, and the ones left out.
 *
 * Written as lines, as `curl -H` takes them, so a repeated header is two lines
 * and the order is the one the reader wrote.
 */
export const prepareHeaders = (lines: readonly string[]): PreparedHeaders => {
  const parsed: Array<[string, string]> = [];

  for (const line of lines) {
    const colon = line.indexOf(':');
    if (colon <= 0) {
      throw new ReplayInputError(`Header "${line.slice(0, 40)}" is not written as "Name: value"`);
    }

    const name = line.slice(0, colon).trim().toLowerCase();
    const value = line.slice(colon + 1).trim();

    if (!TOKEN.test(name) || name.length > REPLAY_LIMITS.headerNameLength) {
      throw new ReplayInputError(`"${name.slice(0, 40)}" is not a header name`);
    }
    if (!FIELD_VALUE.test(value)) {
      throw new ReplayInputError(
        `The value of ${name} holds a line break or a control character, which would end the header`,
      );
    }
    if (value.length > REPLAY_LIMITS.headerValueLength) {
      throw new ReplayInputError(
        `The value of ${name} is longer than ${REPLAY_LIMITS.headerValueLength} characters`,
      );
    }

    parsed.push([name, value]);
  }

  // A header `Connection` names is hop-by-hop as well: `Connection: X-Trace`
  // says X-Trace was for the connection it arrived on (RFC 9110 §7.6.1).
  const namedByConnection = new Set(
    parsed
      .filter(([name]) => name === 'connection')
      .flatMap(([, value]) => value.split(','))
      .map((token) => token.trim().toLowerCase())
      .filter((token) => token.length > 0),
  );

  const headers: Array<[string, string]> = [];
  const stripped: StrippedHeader[] = [];

  for (const [name, value] of parsed) {
    const reason =
      STRIPPED.get(name) ??
      (name.startsWith('proxy-') || namedByConnection.has(name) ? HOP_BY_HOP : undefined);

    if (reason) {
      if (!stripped.some((header) => header.name === name)) stripped.push({ name, reason });
      continue;
    }

    headers.push([name, value]);
  }

  return { headers, stripped };
};

/** A path segment that moves up or stays put once a server resolves it. */
const DOT_SEGMENT = /^(\.|%2e){1,2}$/i;

/** Encodings of the characters a router may read as a separator or an end. */
const ENCODED_SEPARATOR = /%(2f|5c|00)/i;

/** Visible ASCII: anything else has to arrive percent-encoded. */
const VISIBLE_ASCII = /^[\x21-\x7e]+$/;

const BASE = 'http://replay.nestlens.invalid';

const decodedOrRefuse = (pathname: string): string => {
  try {
    return decodeURIComponent(pathname);
  } catch {
    throw new ReplayInputError('The path holds a malformed percent-encoding');
  }
};

/**
 * The path and query a replay may ask for, or a refusal saying why not.
 *
 * Only ever a path on this application: an absolute URL, a scheme, a host, a
 * `//` that a URL parser reads as one, a backslash that some read as a slash,
 * a dot segment written plainly or encoded, an encoded separator, and NestLens's
 * own routes are all refused rather than repaired. A repaired path is one the
 * reader did not write, and the point of the editor is that what is sent is
 * what was read.
 *
 * The result is parsed against a base no request can reach and compared with
 * itself, so a form these rules miss but a URL parser would rewrite is refused
 * too.
 */
export const checkReplayPath = (
  path: string,
  nestlensPath: string | undefined,
  globalPrefix: string | undefined,
): string => {
  if (path.length === 0 || path.length > REPLAY_LIMITS.pathLength) {
    throw new ReplayInputError(`The path must be 1 to ${REPLAY_LIMITS.pathLength} characters`);
  }
  if (!VISIBLE_ASCII.test(path)) {
    throw new ReplayInputError(
      'The path holds a space, a line break or a character outside ASCII; percent-encode it',
    );
  }
  if (!path.startsWith('/')) {
    throw new ReplayInputError(
      'The path must start with "/": a replay goes to this application, never to a URL',
    );
  }
  if (path.startsWith('//') || path.includes('\\')) {
    throw new ReplayInputError(
      'The path starts like a URL with a host of its own; a replay goes to this application only',
    );
  }
  if (path.includes('#')) {
    throw new ReplayInputError('The path holds a fragment, which is never sent to a server');
  }

  const queryAt = path.indexOf('?');
  const pathname = queryAt === -1 ? path : path.slice(0, queryAt);

  if (ENCODED_SEPARATOR.test(pathname)) {
    throw new ReplayInputError('The path holds an encoded "/", "\\" or NUL');
  }
  if (pathname.split('/').some((segment) => DOT_SEGMENT.test(segment))) {
    throw new ReplayInputError('The path holds a "." or ".." segment, plain or encoded');
  }

  const decoded = decodedOrRefuse(pathname);
  if (queryAt !== -1) decodedOrRefuse(path.slice(queryAt + 1).replace(/\+/g, ' '));

  const parsed = new URL(path, BASE);
  if (parsed.origin !== BASE || `${parsed.pathname}${parsed.search}` !== path) {
    throw new ReplayInputError(
      'The path changes once parsed as a URL: percent-encode the characters a URL would ' +
        '(" < > ` { } and, in the query, \'), and leave out an empty "?"',
    );
  }

  // Compared decoded: Fastify's router decodes a path before matching it, so
  // `/nest%6cens/...` reaches NestLens there. Decoding cannot move a path out
  // from under NestLens's prefix, so this covers the path as written too.
  if (isNestLensRequest(decoded, nestlensPath, globalPrefix)) {
    throw new ReplayInputError('A replay cannot be sent to NestLens itself');
  }

  return path;
};

/**
 * What the request watcher stored for an authorization or cookie header before
 * 0.21.0, when it masked headers itself. Such entries outlive an upgrade in
 * SQLite and Redis, and replaying one would send this as the credential.
 */
const WATCHER_HEADER_MASK = '***';

/** What NestLens stores in place of a body over the capture limit. */
const isOmittedBody = (body: string): boolean => {
  try {
    const parsed = JSON.parse(body) as unknown;
    return (
      typeof parsed === 'object' &&
      parsed !== null &&
      (parsed as Record<string, unknown>)._truncated === true &&
      typeof (parsed as Record<string, unknown>)._size === 'number'
    );
  } catch {
    return false;
  }
};

export interface ReplayDraft {
  path: string;
  headers: ReadonlyArray<[string, string]>;
  body?: string;
}

/**
 * Where a draft still holds what masking put in place of a value.
 *
 * A masked value is not the value. Sent as it is, `Authorization: ***REDACTED***`
 * replays a request the application never received — an unauthenticated one —
 * and the answer reads as if it were the original's. So each one is named and
 * the replay refused until the reader types the real value or removes it.
 */
export const unresolvedPlaceholders = (draft: ReplayDraft, mask: string): string[] => {
  const found: string[] = [];
  const masks = [mask, encodeURIComponent(mask)];

  if (masks.some((candidate) => draft.path.includes(candidate))) found.push('path');

  for (const [name, value] of draft.headers) {
    if (value === WATCHER_HEADER_MASK || value.includes(mask)) found.push(`header ${name}`);
  }

  if (draft.body !== undefined && (draft.body.includes(mask) || draft.body.includes('"***"'))) {
    found.push('body');
  }

  return found;
};

/** Whether a draft's body is the size note NestLens kept instead of a body. */
export const isOmittedBodyNote = (body: string | undefined): boolean =>
  body !== undefined && isOmittedBody(body);
