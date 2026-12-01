/**
 * A request's `hostname` is its Host header, and is hidden wherever that is.
 *
 * The request watcher records the Host as `hostname` whatever `captureHeaders`
 * says, so the hostname filter and replay keep working. An application that
 * names `host` in `security.dataMasking.sensitiveHeaders` asked for that value
 * to be hidden; without this it was masked under `headers.host` and stored in
 * the clear beside it.
 */
import { describe, it, expect } from 'vitest';
import { DataMaskerService } from '../../core/data-masker.service';
import { ENTRY_PAYLOAD_SHAPES } from '../../core/entry-payload-shapes';

const REDACTED = '***REDACTED***';

const request = {
  method: 'GET',
  url: '/orders',
  path: '/orders',
  query: {},
  params: {},
  headers: { host: 'internal.shop:8080', accept: '*/*' },
  hostname: 'internal.shop:8080',
  statusCode: 200,
  duration: 1,
};

const masked = (config: ConstructorParameters<typeof DataMaskerService>[0]) =>
  new DataMaskerService(config).maskPayload(request, ENTRY_PAYLOAD_SHAPES.request) as Record<
    string,
    unknown
  > & { headers: Record<string, string> };

describe("a request's hostname", () => {
  it.each([['host'], ['HOST'], ['Host']])(
    'is masked with the Host header when sensitiveHeaders names %s',
    (term) => {
      const stored = masked({ sensitiveHeaders: [term] });

      expect(stored.headers.host).toBe(REDACTED);
      expect(stored.hostname).toBe(REDACTED);
    },
  );

  it('is masked when a body or query term names host, as the header is', () => {
    const stored = masked({ sensitiveParams: ['host'] });

    expect(stored.headers.host).toBe(REDACTED);
    expect(stored.hostname).toBe(REDACTED);
  });

  it('is kept by default, and by a term about another header', () => {
    expect(masked({}).hostname).toBe('internal.shop:8080');
    expect(masked({ sensitiveHeaders: ['x-api-key'] }).hostname).toBe('internal.shop:8080');
  });

  it('is kept under a term that only contains the word, as the header is', () => {
    const stored = masked({ sensitiveHeaders: ['x-forwarded-host'] });

    expect(stored.headers.host).toBe('internal.shop:8080');
    expect(stored.hostname).toBe('internal.shop:8080');
  });
});
