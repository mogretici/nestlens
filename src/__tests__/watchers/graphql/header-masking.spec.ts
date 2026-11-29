import { describe, it, expect } from 'vitest';
import { BaseGraphQLAdapter } from '../../../watchers/graphql/adapters/base.adapter';
import { resolveGraphQLConfig, ResolvedGraphQLConfig } from '../../../watchers/graphql/types';
import { CollectorService } from '../../../core';
import { DataMaskerService } from '../../../core/data-masker.service';
import { ENTRY_PAYLOAD_SHAPES } from '../../../core/entry-payload-shapes';

/** What storage receives for an operation's headers: the collector masks them. */
const stored = (headers: Record<string, string> | undefined): Record<string, string> =>
  (
    new DataMaskerService().maskPayload({ headers }, ENTRY_PAYLOAD_SHAPES.graphql) as {
      headers: Record<string, string>;
    }
  ).headers;

/**
 * Minimal concrete adapter so the protected header helpers on
 * BaseGraphQLAdapter can be exercised in isolation.
 */
class TestAdapter extends BaseGraphQLAdapter {
  readonly type = 'apollo' as const;
  isAvailable(): boolean {
    return true;
  }
  getPlugin(): unknown {
    return {};
  }
  publicMask(headers: Record<string, unknown>): Record<string, string> {
    return this.maskHeaders(headers);
  }
  publicCapture(request: unknown): Record<string, string> | undefined {
    return this.captureRequestHeaders(request);
  }
}

function makeAdapter(config: ResolvedGraphQLConfig): TestAdapter {
  const adapter = new TestAdapter();
  adapter.initialize(config, {} as CollectorService);
  return adapter;
}

describe('GraphQL header masking', () => {
  describe('resolveGraphQLConfig sensitiveHeaders', () => {
    it("holds none by default: the built-in header terms are the collector's", () => {
      expect(resolveGraphQLConfig(true).sensitiveHeaders).toEqual([]);
    });

    it('holds the headers this watcher adds', () => {
      const config = resolveGraphQLConfig({ sensitiveHeaders: ['x-csrf-token', 'x-session-id'] });
      expect(config.sensitiveHeaders).toEqual(['x-csrf-token', 'x-session-id']);
    });
  });

  describe('maskHeaders', () => {
    it('stores the built-in sensitive headers masked, regardless of casing', () => {
      const adapter = makeAdapter(resolveGraphQLConfig(true));
      const masked = stored(
        adapter.publicMask({
          Authorization: 'Bearer secret',
          Cookie: 'session=abc',
          'X-Api-Key': 'key-123',
          'content-type': 'application/json',
        }),
      );
      expect(masked.Authorization).toBe('***REDACTED***');
      expect(masked.Cookie).toBe('***REDACTED***');
      expect(masked['X-Api-Key']).toBe('***REDACTED***');
      expect(masked['content-type']).toBe('application/json');
    });

    it('masks additional user-configured headers', () => {
      const adapter = makeAdapter(resolveGraphQLConfig({ sensitiveHeaders: ['x-csrf-token'] }));
      const masked = adapter.publicMask({ 'x-csrf-token': 'tok', accept: 'application/json' });
      expect(masked['x-csrf-token']).toBe('***REDACTED***');
      expect(masked.accept).toBe('application/json');
    });

    it('stringifies numeric and boolean header values', () => {
      const adapter = makeAdapter(resolveGraphQLConfig(true));
      const masked = adapter.publicMask({ 'content-length': 42, 'x-flag': true });
      expect(masked['content-length']).toBe('42');
      expect(masked['x-flag']).toBe('true');
    });

    it('joins array header values', () => {
      const adapter = makeAdapter(resolveGraphQLConfig(true));
      const masked = adapter.publicMask({ 'accept-language': ['en', 'tr'] });
      expect(masked['accept-language']).toBe('en, tr');
    });
  });

  describe('captureRequestHeaders', () => {
    it('returns undefined when captureHeaders is disabled', () => {
      const adapter = makeAdapter(resolveGraphQLConfig({ captureHeaders: false }));
      expect(adapter.publicCapture({ headers: { authorization: 'Bearer x' } })).toBeUndefined();
    });

    it('captures and masks headers from a request when enabled', () => {
      const adapter = makeAdapter(resolveGraphQLConfig(true));
      const result = adapter.publicCapture({
        headers: { authorization: 'Bearer x', 'user-agent': 'test-client' },
      });
      expect(stored(result)).toEqual({
        authorization: '***REDACTED***',
        'user-agent': 'test-client',
      });
    });
  });
});
