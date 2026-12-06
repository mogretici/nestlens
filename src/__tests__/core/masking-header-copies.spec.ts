/**
 * A value NestLens reads from a request header and records in a field of its
 * own is hidden wherever that header is.
 *
 * A request's and a GraphQL operation's `userAgent` is the `User-Agent`
 * header, and their `ip` is read from `X-Forwarded-For` when a proxy is
 * trusted — by NestLens under `trustProxy`, by Express or Fastify under their
 * own. Both are recorded whatever `captureHeaders` says. An application that
 * names one of those headers in `security.dataMasking.sensitiveHeaders` asked
 * for its value to be hidden; without this it was masked under `headers` and
 * stored in the clear beside it.
 */
import { describe, it, expect } from 'vitest';
import { DataMaskerService, DataMaskerConfig } from '../../core/data-masker.service';
import { ENTRY_PAYLOAD_SHAPES } from '../../core/entry-payload-shapes';

const REDACTED = '***REDACTED***';
const ADDRESS = '203.0.113.7';
const CLIENT = 'Mozilla/5.0 (Macintosh)';

const headers = {
  'user-agent': CLIENT,
  'x-forwarded-for': `${ADDRESS}, 10.0.0.1`,
  'x-real-ip': ADDRESS,
  accept: '*/*',
};

const recorded = {
  request: {
    method: 'GET',
    url: '/orders',
    path: '/orders',
    query: {},
    params: {},
    headers,
    ip: ADDRESS,
    userAgent: CLIENT,
    statusCode: 200,
    duration: 1,
  },
  graphql: {
    operationType: 'query',
    query: '{ orders { id } }',
    queryHash: 'h',
    duration: 1,
    statusCode: 200,
    hasErrors: false,
    headers,
    ip: ADDRESS,
    userAgent: CLIENT,
  },
} as const;

type Stored = Record<string, unknown> & { headers: Record<string, string> };

const masked = (type: keyof typeof recorded, config: DataMaskerConfig): Stored =>
  new DataMaskerService(config).maskPayload(recorded[type], ENTRY_PAYLOAD_SHAPES[type]) as Stored;

describe.each(['request', 'graphql'] as const)("a %s's user agent", (type) => {
  it.each([['user-agent'], ['User-Agent'], ['useragent']])(
    'is masked with the User-Agent header when sensitiveHeaders names %s',
    (term) => {
      const stored = masked(type, { sensitiveHeaders: [term] });

      expect(stored.headers['user-agent']).toBe(REDACTED);
      expect(stored.userAgent).toBe(REDACTED);
    },
  );

  it('is masked when a body or query term covers user-agent, as the header is', () => {
    const stored = masked(type, { sensitiveParams: ['user-agent'] });

    expect(stored.headers['user-agent']).toBe(REDACTED);
    expect(stored.userAgent).toBe(REDACTED);
  });

  it('is masked by a body or query term covering its own name, as before', () => {
    expect(masked(type, { sensitiveParams: ['agent'] }).userAgent).toBe(REDACTED);
  });

  it('is kept by default, and by a term about another header', () => {
    expect(masked(type, {}).userAgent).toBe(CLIENT);
    expect(masked(type, { sensitiveHeaders: ['x-forwarded-for'] }).userAgent).toBe(CLIENT);
  });
});

describe.each(['request', 'graphql'] as const)("a %s's client address", (type) => {
  it.each([['x-forwarded-for'], ['X-Forwarded-For'], ['forwarded'], ['for']])(
    'is masked with X-Forwarded-For when sensitiveHeaders names %s',
    (term) => {
      const stored = masked(type, { sensitiveHeaders: [term] });

      expect(stored.headers['x-forwarded-for']).toBe(REDACTED);
      expect(stored.ip).toBe(REDACTED);
    },
  );

  it('is masked when a body or query term covers x-forwarded-for, as the header is', () => {
    const stored = masked(type, { sensitiveParams: ['x-forwarded-for'] });

    expect(stored.headers['x-forwarded-for']).toBe(REDACTED);
    expect(stored.ip).toBe(REDACTED);
  });

  it('is masked by a body or query term covering its own name, as before', () => {
    expect(masked(type, { sensitiveParams: ['ip'] }).ip).toBe(REDACTED);
  });

  it('is kept by default, and by a term about another header', () => {
    expect(masked(type, {}).ip).toBe(ADDRESS);
    expect(masked(type, { sensitiveHeaders: ['user-agent'] }).ip).toBe(ADDRESS);
  });

  it('is kept under a header NestLens never reads the address from', () => {
    // Neither NestLens, Express nor Fastify takes the client from X-Real-IP or
    // Forwarded; hiding them hides those headers, not the address.
    const stored = masked(type, { sensitiveHeaders: ['x-real-ip'] });

    expect(stored.headers['x-real-ip']).toBe(REDACTED);
    expect(stored.ip).toBe(ADDRESS);
  });
});

describe('an address read from the socket', () => {
  it("is not tied to X-Forwarded-For: a WebSocket's handshake address", () => {
    const stored = new DataMaskerService({ sensitiveHeaders: ['x-forwarded-for'] }).maskPayload(
      { event: 'ping', gateway: 'G', handler: 'h', status: 'success', duration: 1, ip: ADDRESS },
      ENTRY_PAYLOAD_SHAPES.websocket,
    ) as { ip: string };

    expect(stored.ip).toBe(ADDRESS);
  });

  it("is not tied to X-Forwarded-For: a microservice message's remote address", () => {
    const stored = new DataMaskerService({ sensitiveHeaders: ['x-forwarded-for'] }).maskPayload(
      {
        transport: 'TCP',
        pattern: 'p',
        kind: 'message',
        status: 'success',
        duration: 1,
        context: { remoteAddress: ADDRESS },
      },
      ENTRY_PAYLOAD_SHAPES.message,
    ) as { context: { remoteAddress: string } };

    expect(stored.context.remoteAddress).toBe(ADDRESS);
  });
});
