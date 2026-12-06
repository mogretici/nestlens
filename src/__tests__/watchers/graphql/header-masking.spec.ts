import { describe, it, expect } from 'vitest';
import { BaseGraphQLAdapter } from '../../../watchers/graphql/adapters/base.adapter';
import { resolveGraphQLConfig, ResolvedGraphQLConfig } from '../../../watchers/graphql/types';
import { CollectorService } from '../../../core';
import { DataMaskerService } from '../../../core/data-masker.service';
import { ENTRY_PAYLOAD_SHAPES } from '../../../core/entry-payload-shapes';
import { GraphQLPayload } from '../../../types';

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
  publicCollect(payload: GraphQLPayload, immediate = false): Promise<void> {
    return immediate ? this.collectEntryImmediate(payload, 'r1') : this.collectEntry(payload, 'r1');
  }
}

function makeAdapter(
  config: ResolvedGraphQLConfig,
  collector = {} as CollectorService,
): TestAdapter {
  const adapter = new TestAdapter();
  adapter.initialize(config, collector);
  return adapter;
}

const ADDRESS = '203.0.113.7';
const CLIENT = 'test-client/1.0';

/** What an adapter hands the collector for an operation from ADDRESS and CLIENT. */
const handedOver = async (
  config: ResolvedGraphQLConfig,
  immediate: boolean,
): Promise<GraphQLPayload> => {
  const handed: GraphQLPayload[] = [];
  const record = async (_type: string, payload: GraphQLPayload): Promise<null> => {
    handed.push(payload);
    return null;
  };
  const adapter = makeAdapter(config, {
    collect: record,
    collectImmediate: record,
  } as unknown as CollectorService);

  await adapter.publicCollect(
    {
      operationType: 'query',
      query: '{ orders { id } }',
      queryHash: 'h',
      duration: 1,
      statusCode: 200,
      hasErrors: false,
      ip: ADDRESS,
      userAgent: CLIENT,
    },
    immediate,
  );

  const [payload] = handed;
  if (!payload) throw new Error('nothing collected');
  return payload;
};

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

  describe("the values read from a header the watcher's sensitiveHeaders hides", () => {
    it.each([false, true])(
      'masks userAgent under user-agent and ip under x-forwarded-for (immediate: %s)',
      async (immediate) => {
        const payload = await handedOver(
          resolveGraphQLConfig({ sensitiveHeaders: ['User-Agent', 'x-forwarded-for'] }),
          immediate,
        );

        expect(payload.userAgent).toBe('***REDACTED***');
        expect(payload.ip).toBe('***REDACTED***');
      },
    );

    it('masks each only under its own header', async () => {
      const agent = await handedOver(
        resolveGraphQLConfig({ sensitiveHeaders: ['user-agent'] }),
        false,
      );
      const address = await handedOver(
        resolveGraphQLConfig({ sensitiveHeaders: ['forwarded'] }),
        false,
      );

      expect([agent.userAgent, agent.ip]).toEqual(['***REDACTED***', ADDRESS]);
      expect([address.userAgent, address.ip]).toEqual([CLIENT, '***REDACTED***']);
    });

    it('leaves both by default and under a header neither is read from', async () => {
      const plain = await handedOver(resolveGraphQLConfig(true), false);
      const other = await handedOver(
        resolveGraphQLConfig({ sensitiveHeaders: ['x-real-ip'] }),
        false,
      );

      expect([plain.userAgent, plain.ip]).toEqual([CLIENT, ADDRESS]);
      expect([other.userAgent, other.ip]).toEqual([CLIENT, ADDRESS]);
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
