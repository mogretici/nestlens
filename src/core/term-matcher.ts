/**
 * Whether a field name is covered by a masking term: the one rule NestLens
 * uses for it, wherever it masks by name — the collector, the HTTP client
 * watcher's bodies and the GraphQL watcher's variables and responses.
 *
 * Substring matching masked the default `token` in Typesense's
 * `token_separators` and in every `tokenizer` and `tokenCount`, values that
 * describe or count and that a reader then could not see. A first fix masked a
 * term only when a known derivative (`hash`, `key`, `number`) followed it, and
 * that leaked every credential whose tail it did not know: `privateKeyPem`,
 * `tokenString`, `secretB64`, `apiKeyHeader`, `ssnLast4`, `x-api-key-id`.
 *
 * So the rule is the other way round. A term masks a name it is found in,
 * unless what follows it is a tail on {@link DESCRIPTIVE_TAILS} — a short list
 * of words that say something *about* the value and never hold it:
 *
 * | Term       | Masks                                                      | Leaves                                    |
 * | ---------- | ---------------------------------------------------------- | ----------------------------------------- |
 * | `token`    | `accessToken`, `x-auth-token`, `tokenString`, `token_2`    | `tokenCount`, `token_separators`, `tokenizer` |
 * | `password` | `passwordSalt`, `passwordNew`, `newpassword`               | `passwordPolicy`, `passwordless`          |
 * | `secret`   | `clientSecret`, `secretB64`, `mysecretkey`, `secretary`    |                                           |
 *
 * Where it is found: a term of four letters or more anywhere in the name, as
 * the substring rule found it; a shorter one — `pin`, `ssn`, `cvv` — only where
 * it starts or ends a word (`pinCode`, `userpin`, `ssnlast4`, `cvvcode`),
 * because three letters turn up inside unrelated words (`shipping`, `spinner`,
 * `className`) far more often than they mark a field. A word that merely starts
 * with one — `isPinned` — is masked: when unsure, a name is masked.
 */

/**
 * What may follow a term in a name that only describes the value: a count, a
 * length, a limit, a time it expires, its type, the policy it follows, a switch
 * for it. Each is a word no application stores the secret itself under. A
 * tail not on the list — `pem`, `string`, `b64`, `id`, `url`, `header`, a
 * digit — masks.
 */
const DESCRIPTIVE_TAILS = new Set([
  'separator',
  'separators',
  'izer',
  'izers',
  'count',
  'counts',
  'length',
  'minlength',
  'maxlength',
  'limit',
  'limits',
  'threshold',
  'type',
  'types',
  'expires',
  'expiresat',
  'expiresin',
  'expiry',
  'ttl',
  'policy',
  'less',
  'required',
  'enabled',
  'strength',
]);

/** Terms shorter than this are only found where they start or end a word. */
const ANYWHERE_FROM = 4;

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

function covers(name: string, terms: readonly string[], prefixes: readonly string[]): boolean {
  const segments = splitSegments(name);
  if (segments.length === 0) return false;

  const joined = segments.join('');
  if (prefixes.some((prefix) => joined.startsWith(prefix))) return true;

  const bounds = new Set<number>([0]);
  let length = 0;
  for (const segment of segments) {
    length += segment.length;
    bounds.add(length);
  }

  for (let at = 0; at < joined.length; at += 1) {
    // Every term found here, singular and plural: `tokens_count` is `tokens`
    // and `count`, `token_separators` is `token` and `separators`. The place
    // masks unless one of them leaves a descriptive tail.
    let masks = false;
    for (const term of terms) {
      if (!joined.startsWith(term, at)) continue;

      const end = at + term.length;
      if (term.length < ANYWHERE_FROM && !bounds.has(at) && !bounds.has(end)) continue;
      if (DESCRIPTIVE_TAILS.has(joined.slice(end))) {
        masks = false;
        break;
      }
      masks = true;
    }
    if (masks) return true;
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
