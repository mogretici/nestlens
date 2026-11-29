/**
 * One rule decides whether a masking term covers a field name, wherever
 * NestLens masks by name.
 *
 * Measured on a deployment searching through Typesense: the default `token`
 * masked every `token_separators` in the search parameters it sent and the
 * ones Typesense echoed back. A term now masks a name it is found in unless
 * what follows it only describes the value — a count, a length, a policy,
 * separators — and a term of under four letters counts only where it ends a
 * word. See `core/term-matcher.ts`.
 */
import { describe, it, expect } from 'vitest';
import { createTermMatcher } from '../../core/term-matcher';
import { DataMaskerService } from '../../core/data-masker.service';
import { ENTRY_PAYLOAD_SHAPES } from '../../core/entry-payload-shapes';
import { CollectorService } from '../../core/collector.service';
import { NestLensConfig } from '../../nestlens.config';
import { HttpClientWatcher } from '../../watchers/http-client.watcher';
import { sanitizeVariables } from '../../watchers/graphql/utils/variable-sanitizer';

const MASKED_UNDER_TOKEN = [
  'token',
  'Token',
  'accessToken',
  'access_token',
  'x-auth-token',
  'X-CSRF-Token',
  'apiTokens',
  'token_2',
  'token2',
  'accesstoken',
  'refreshTokenHash',
  'passwordResetToken',
];

const READABLE_UNDER_TOKEN = [
  'token_separators',
  'tokenSeparators',
  'tokenizer',
  'tokenCount',
  'token_count',
  'drop_tokens_threshold',
];

describe('what a masking term covers', () => {
  const token = createTermMatcher(['token']);

  it.each(MASKED_UNDER_TOKEN)('`token` covers %s', (name) => {
    expect(token(name)).toBe(true);
  });

  it.each(READABLE_UNDER_TOKEN)('`token` leaves %s readable', (name) => {
    expect(token(name)).toBe(false);
  });

  it.each([
    ['password', 'confirmPassword', true],
    ['password', 'passwordConfirmation', true],
    ['password', 'passwordHash', true],
    ['password', 'passwordhash', true],
    ['password', 'newpassword', true],
    ['password', 'passwordless', false],
    ['password', 'passwordPolicy', false],
    ['secret', 'clientSecret', true],
    ['secret', 'stripeSecretKey', true],
    // Not a descriptive tail: when unsure, a name is masked.
    ['secret', 'secretary', true],
    ['token', 'tokenBudget', true],
    ['token', 'tokenString', true],
    ['credit_card', 'creditCardNumber', true],
    ['api_key', 'x-api-key', true],
    ['api_key', 'apiKeyV2', true],
    ['apiKey', 'api_key', true],
    ['authorization', 'proxy-authorization', true],
    ['cookie', 'set-cookie', true],
    ['pin', 'shipping', false],
    // A short term counts where it starts or ends a word: `isPinned` starts its
    // second word with `pin` and is masked; `shipping` holds it mid-word.
    ['pin', 'isPinned', true],
    ['ssn', 'className', false],
    ['ssn', 'ssnlast4', true],
    ['cvv', 'cvvcode', true],
    ['pin', 'pinCode', true],
    ['internal*', 'internalNotes', true],
  ])('`%s` on %s: %s', (term, name, masked) => {
    expect(createTermMatcher([term])(name)).toBe(masked);
  });

  it('ignores a term with nothing in it', () => {
    expect(createTermMatcher(['', '--'])('anything')).toBe(false);
  });
});

const TYPESENSE_PARAMS = {
  q: 'shirt',
  first_q: 'shirt',
  query_by: 'name',
  token_separators: ['-'],
  per_page: 10,
};

describe('the default `token`, wherever the collector masks', () => {
  const masker = new DataMaskerService();

  it('leaves Typesense search parameters readable in a body and a URL', () => {
    expect(masker.maskBody({ searches: [TYPESENSE_PARAMS] })).toEqual({
      searches: [TYPESENSE_PARAMS],
    });
    expect(masker.maskUrl('/collections/p/documents/search?q=shirt&token_separators=-')).toBe(
      '/collections/p/documents/search?q=shirt&token_separators=-',
    );
  });

  it('still masks the credentials it is for', () => {
    expect(
      masker.maskPayload(
        {
          method: 'POST',
          url: '/login?access_token=abc',
          path: '/login',
          statusCode: 200,
          duration: 1,
          body: { accessToken: 'abc', refresh_token: 'def', tokenCount: 3 },
        },
        ENTRY_PAYLOAD_SHAPES.request,
      ),
    ).toMatchObject({
      url: '/login?access_token=***REDACTED***',
      body: { accessToken: '***REDACTED***', refresh_token: '***REDACTED***', tokenCount: 3 },
    });
  });
});

describe('the HTTP client watcher, before the collector', () => {
  it('leaves Typesense search parameters readable in a response', async () => {
    const entries: { responseBody?: unknown }[] = [];
    const collector = {
      collect: async (_type: string, payload: { responseBody?: unknown }) =>
        void entries.push(payload),
      collectImmediate: async () => null,
    } as unknown as CollectorService;
    const watcher = new HttpClientWatcher(
      collector,
      { watchers: { httpClient: true } } as unknown as NestLensConfig,
      undefined,
    );

    (
      watcher as unknown as {
        collectEntry: (
          config: unknown,
          statusCode?: number,
          headers?: Record<string, unknown>,
          data?: unknown,
        ) => void;
      }
    ).collectEntry(
      { method: 'POST', url: 'http://typesense:8108/multi_search', data: {}, headers: {} },
      200,
      {},
      { results: [{ request_params: TYPESENSE_PARAMS, access_token: 'abc' }] },
    );
    await new Promise((resolve) => setTimeout(resolve, 20));

    expect(entries[0]?.responseBody).toEqual({
      results: [{ request_params: TYPESENSE_PARAMS, access_token: '***REDACTED***' }],
    });
  });
});

describe('the GraphQL watcher', () => {
  it('answers as the collector does', () => {
    expect(
      sanitizeVariables({ token_separators: ['-'], newpassword: 'x', tokenCount: 2 }, [
        'token',
        'password',
      ]),
    ).toEqual({ token_separators: ['-'], newpassword: '***REDACTED***', tokenCount: 2 });
  });
});
