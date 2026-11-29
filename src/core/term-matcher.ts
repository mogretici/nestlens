/**
 * Whether a field name is covered by a masking term: the one rule NestLens
 * uses for it, wherever it masks by name — the collector, the HTTP client
 * watcher's bodies and the GraphQL watcher's variables and responses.
 *
 * Two rules used to answer this. The collector compared normalised names by
 * substring, so the default `token` masked Typesense's `token_separators` and
 * any `tokenizer`, `tokenCount` or `tokenBudget` — values that describe or
 * count, which a reader then could not see — while the GraphQL watcher matched
 * whole words and left them readable. The same term gave a different answer
 * depending on which tab the field was recorded in.
 *
 * A term covers a field when it ends where a word ends and nothing but a
 * derivative follows it:
 *
 * | Term       | Masks                                                  | Leaves                          |
 * | ---------- | ------------------------------------------------------ | ------------------------------- |
 * | `token`    | `token`, `accessToken`, `x-auth-token`, `apiTokens`,   | `tokenCount`, `token_separators`, |
 * |            | `token_2`, `accesstoken`                               | `tokenizer`                     |
 * | `password` | `confirmPassword`, `passwordHash`, `newpassword`       | `passwordless`, `passwordPolicy` |
 * | `secret`   | `clientSecret`, `stripeSecretKey`                      | `secretary`                     |
 *
 * The start is free: `newpassword` and `accesstoken` are written as one word,
 * and leaving them readable would trade a few over-masked fields for leaked
 * credentials. The end is not: what follows the term says whether the field
 * holds the secret (`passwordHash`, `secretKey`) or something about it
 * (`tokenCount`).
 */

/**
 * Words that name something *made from* a sensitive field rather than something
 * that merely counts or describes it.
 *
 * `passwordHash` is as sensitive as the password, `stripeSecretKey` as the
 * secret and `creditCardNumber` as the card, so a term still masks when only
 * these follow it. `tokenCount` is a number of tokens and stays readable.
 */
const DERIVATIVE_SEGMENTS = new Set([
  'hash',
  'hashed',
  'key',
  'keys',
  'value',
  'values',
  'code',
  'codes',
  'number',
  'numbers',
  'num',
  'no',
  'confirm',
  'confirmation',
  'plain',
  'raw',
  'encrypted',
  'digest',
]);

const DIGITS = /^\d+$/;

/** A version marker: the `v` of `apiKeyV2`, which the digit split leaves alone. */
const VERSION = /^v$/;

/**
 * How many distinct field names one matcher will remember.
 *
 * A payload's names come from a schema, a header set and a query string — a
 * few dozen names repeated across every entry — so the memo answers nearly
 * every lookup after the first entry. A body assembled by whoever is calling
 * has no such bound, which is why there is a cap; past it the answers stay
 * correct and are recomputed.
 */
const MEMO_LIMIT = 1024;

/**
 * A field name split into its words, lower case.
 *
 * `apiToken`, `api_token` and `API-TOKEN` are one field written three ways, and
 * a payload uses whichever its author preferred, so a term list does not have
 * to enumerate them. `token2` is `token_2` written without the separator.
 */
export function splitSegments(name: string): string[] {
  const spaced = name
    .replace(/([a-z0-9])([A-Z])/g, '$1 $2')
    .replace(/([A-Z]+)([A-Z][a-z])/g, '$1 $2')
    .replace(/([a-zA-Z])(\d)/g, '$1 $2');

  const segments: string[] = [];
  for (const part of spaced.split(/[^a-zA-Z0-9]+/)) {
    if (part.length > 0) segments.push(part.toLowerCase());
  }

  return segments;
}

/**
 * A term and its plural.
 *
 * A schema names a collection for what it holds — `tokens`, `apiKeys`,
 * `creditCards` — while the singular is what anybody writes in a term list.
 */
function pluralForms(term: string): string[] {
  if (term.endsWith('s')) return [term];
  if (/[^aeiou]y$/.test(term)) return [term, `${term.slice(0, -1)}ies`];

  return [term, `${term}s`];
}

const isDerivative = (word: string): boolean =>
  DIGITS.test(word) || VERSION.test(word) || DERIVATIVE_SEGMENTS.has(word);

/** Whether everything after `end` in the joined name is derivative. */
function tailIsDerivative(
  segments: readonly string[],
  ends: readonly number[],
  end: number,
): boolean {
  let index = ends.findIndex((segmentEnd) => segmentEnd >= end);
  if (index === -1) return true;

  if (ends[index] > end) {
    const start = index === 0 ? 0 : ends[index - 1];
    if (!isDerivative(segments[index].slice(end - start))) return false;
  }

  for (index += 1; index < segments.length; index += 1) {
    if (!isDerivative(segments[index])) return false;
  }

  return true;
}

function covers(name: string, terms: readonly string[], prefixes: readonly string[]): boolean {
  const segments = splitSegments(name);
  if (segments.length === 0) return false;

  const joined = segments.join('');
  if (prefixes.some((prefix) => joined.startsWith(prefix))) return true;

  const ends: number[] = [];
  let length = 0;
  for (const segment of segments) {
    length += segment.length;
    ends.push(length);
  }

  for (const term of terms) {
    for (let at = joined.indexOf(term); at !== -1; at = joined.indexOf(term, at + 1)) {
      if (tailIsDerivative(segments, ends, at + term.length)) return true;
    }
  }

  return false;
}

/**
 * A matcher for one term list, with its answers remembered.
 *
 * A term ending in `*` is an explicit opt-in to breadth and matches any name
 * that starts with it.
 */
export const createTermMatcher = (terms: readonly string[]): ((fieldName: string) => boolean) => {
  const words = new Set<string>();
  const prefixes: string[] = [];

  for (const term of terms) {
    if (term.endsWith('*')) {
      const prefix = splitSegments(term.slice(0, -1)).join('');
      if (prefix.length > 0) prefixes.push(prefix);
      continue;
    }

    const word = splitSegments(term).join('');
    if (word.length > 0) pluralForms(word).forEach((form) => words.add(form));
  }

  const compiled = [...words];
  const memo = new Map<string, boolean>();

  return (fieldName: string): boolean => {
    const remembered = memo.get(fieldName);
    if (remembered !== undefined) return remembered;

    const result = covers(fieldName, compiled, prefixes);
    if (memo.size < MEMO_LIMIT) memo.set(fieldName, result);

    return result;
  };
};
