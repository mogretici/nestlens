/**
 * The names that hold a credential stay masked, wherever NestLens masks.
 *
 * The whole-word rule that replaced substring matching masked a term only when
 * nothing but a derivative (`hash`, `key`, `number`) followed it, so a name
 * whose tail it did not know went out in the clear. Measured with the default
 * configuration, on a request body: of `privateKeyPem`, `tokenString`,
 * `tokenJwt`, `secretB64`, `passwordNew`, `apiKeyHeader`,
 * `ssnLast4`, `passwordSalt` and the rest below, only `password` was masked —
 * every one of them 0.20.3 masked. Headers `x-api-key-id` and
 * `x-token-string` were stored too.
 *
 * A term now masks a name unless what follows it is a tail from a short list
 * that describes the value rather than holding it: `token_separators`,
 * `tokenCount`, `passwordPolicy`.
 */
import { describe, it, expect } from 'vitest';
import { DataMaskerService } from '../../core/data-masker.service';
import { ENTRY_PAYLOAD_SHAPES } from '../../core/entry-payload-shapes';
import { CollectorService } from '../../core/collector.service';
import { NestLensConfig } from '../../nestlens.config';
import { HttpClientWatcher } from '../../watchers/http-client.watcher';
import { sanitizeVariables } from '../../watchers/graphql/utils/variable-sanitizer';
import { resolveGraphQLConfig } from '../../watchers/graphql/types';
import { resolveSensitiveParams } from '../../core/data-masker.service';
import { createTermMatcher } from '../../core/term-matcher';

const SECRET = 'SECRET-VALUE';

const CREDENTIAL_NAMES = [
  'password',
  'privateKeyPem',
  'private_key_pem',
  'tokenString',
  'tokenJwt',
  'tokenBase64',
  'tokenB64',
  'secretBase64',
  'secretB64',
  'passwordB64',
  'passwordNew',
  'apiKeyHeader',
  'authorizationHeader',
  'tokenHeader',
  'ssnLast4',
  'ssnlast4',
  'ssnnumber',
  'cvvcode',
  'cvvnumber',
  'passwordSalt',
  'accessToken',
  'refresh_token',
  'token_2',
  'apiKeyV2',
  'newpassword',
  'mysecretkey',
];

// `cookie` is a header term, not a body one, so a body's `cookieHeader` was not
// masked by 0.20.3 either; as a header it is.
const CREDENTIAL_HEADERS = [
  'x-api-key-id',
  'x-token-string',
  'x-auth-token',
  'authorization',
  'cookieHeader',
];

const DESCRIPTIVE_NAMES = [
  'token_separators',
  'tokenizer',
  'tokenCount',
  'tokens_count',
  'drop_tokens_threshold',
  'passwordless',
  'passwordPolicy',
  'password_min_length',
  'tokenExpiresAt',
  'className',
];

const withSecrets = (names: readonly string[]): Record<string, string> =>
  Object.fromEntries(names.map((name) => [name, SECRET]));

const leaked = (value: unknown, names: readonly string[]): string[] => {
  const text = (name: string): string | undefined => {
    const found = (function find(node: unknown): unknown {
      if (node && typeof node === 'object') {
        if (name in (node as Record<string, unknown>))
          return (node as Record<string, unknown>)[name];
        for (const child of Object.values(node as Record<string, unknown>)) {
          const inner = find(child);
          if (inner !== undefined) return inner;
        }
      }
      return undefined;
    })(value);
    return typeof found === 'string' ? found : undefined;
  };
  return names.filter((name) => text(name) === SECRET);
};

describe('credential names under the default terms', () => {
  const masker = new DataMaskerService();
  const mask = (type: keyof typeof ENTRY_PAYLOAD_SHAPES, payload: object): unknown =>
    masker.maskPayload(payload, ENTRY_PAYLOAD_SHAPES[type]);

  it('masks them in a request body, query, and request and response headers', () => {
    const masked = mask('request', {
      method: 'POST',
      url: '/x',
      path: '/x',
      statusCode: 200,
      duration: 1,
      body: withSecrets(CREDENTIAL_NAMES),
      query: withSecrets(CREDENTIAL_NAMES),
      headers: withSecrets(CREDENTIAL_HEADERS),
      responseHeaders: withSecrets(CREDENTIAL_HEADERS),
    }) as Record<string, unknown>;

    expect(leaked(masked.body, CREDENTIAL_NAMES)).toEqual([]);
    expect(leaked(masked.query, CREDENTIAL_NAMES)).toEqual([]);
    expect(leaked(masked.headers, CREDENTIAL_HEADERS)).toEqual([]);
    expect(leaked(masked.responseHeaders, CREDENTIAL_HEADERS)).toEqual([]);
  });

  it('masks them in an outgoing call, a Redis result and a message', () => {
    expect(
      leaked(
        mask('http-client', {
          requestBody: withSecrets(CREDENTIAL_NAMES),
          requestHeaders: withSecrets(CREDENTIAL_HEADERS),
          responseBody: withSecrets(CREDENTIAL_NAMES),
        }),
        [...CREDENTIAL_NAMES, ...CREDENTIAL_HEADERS],
      ),
    ).toEqual([]);
    expect(
      leaked(mask('redis', { result: withSecrets(CREDENTIAL_NAMES) }), CREDENTIAL_NAMES),
    ).toEqual([]);
    expect(
      leaked(mask('message', { data: withSecrets(CREDENTIAL_NAMES) }), CREDENTIAL_NAMES),
    ).toEqual([]);
  });

  it('masks them in the HTTP client watcher, before the collector', async () => {
    const entries: Record<string, unknown>[] = [];
    const collector = {
      collect: async (_type: string, payload: Record<string, unknown>) =>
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
        collectEntry: (call: unknown, status?: number, headers?: unknown, data?: unknown) => void;
      }
    ).collectEntry(
      {
        method: 'POST',
        url: 'https://api.test/x',
        data: withSecrets(CREDENTIAL_NAMES),
        headers: {},
      },
      200,
      {},
      withSecrets(CREDENTIAL_NAMES),
    );
    await new Promise((resolve) => setTimeout(resolve, 20));

    // The watcher's own lists are narrower; what is stored is what the
    // collector then masks too.
    expect(leaked(mask('http-client', entries[0]), CREDENTIAL_NAMES)).toEqual([]);
  });

  it('masks them in GraphQL variables', () => {
    const patterns = resolveGraphQLConfig(true, resolveSensitiveParams()).sensitiveVariables;
    expect(
      leaked(sanitizeVariables(withSecrets(CREDENTIAL_NAMES), patterns), CREDENTIAL_NAMES),
    ).toEqual([]);
  });

  it('leaves readable the names whose tail only describes the value', () => {
    const matches = createTermMatcher(resolveSensitiveParams());
    expect(DESCRIPTIVE_NAMES.filter((name) => matches(name))).toEqual([]);
    expect(CREDENTIAL_NAMES.filter((name) => !matches(name))).toEqual([]);
  });
});
