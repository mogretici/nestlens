/**
 * `cookie` is a default body and query term.
 *
 * It was a header term only, so the same session cookie was masked in a
 * request's `cookie` header and stored readable when an application echoed it
 * into a body (`{ "cookie": "sid=…" }`), a GraphQL variable or a job's data.
 * A descriptive tail still leaves a name readable: `cookiePolicy` says how
 * cookies are handled and holds none.
 */
import { describe, it, expect } from 'vitest';
import { DataMaskerService, resolveSensitiveParams } from '../../core/data-masker.service';
import { ENTRY_PAYLOAD_SHAPES } from '../../core/entry-payload-shapes';
import { createTermMatcher } from '../../core/term-matcher';

const SECRET = 'sid=s%3A9f3a.k1';

describe('cookie, a default term', () => {
  const matches = createTermMatcher(resolveSensitiveParams());

  it.each(['cookie', 'Cookie', 'sessionCookie', 'cookie_value', 'cookies', 'authCookie'])(
    'masks %s',
    (name) => {
      expect(matches(name)).toBe(true);
    },
  );

  it.each(['cookiePolicy', 'cookie_expires', 'cookieCount'])('leaves %s readable', (name) => {
    expect(matches(name)).toBe(false);
  });

  it('masks it in a request body as the collector stores it', () => {
    const masker = new DataMaskerService();
    const stored = masker.maskPayload(
      { method: 'POST', url: '/session', body: { cookie: SECRET, cookiePolicy: 'strict' } },
      ENTRY_PAYLOAD_SHAPES.request,
    ) as { body: Record<string, unknown> };

    expect(stored.body).toEqual({ cookie: '***REDACTED***', cookiePolicy: 'strict' });
  });

  it('is left out with a replace list that does not name it', () => {
    const only = createTermMatcher(resolveSensitiveParams({ replace: ['password'] }));

    expect(only('cookie')).toBe(false);
  });
});
