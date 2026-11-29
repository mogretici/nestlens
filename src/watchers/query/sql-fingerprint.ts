/**
 * How much of a fingerprint is kept as text. Longer statements keep this much
 * followed by a hash of the whole, so two long statements that share their
 * first kilobyte still come out apart, and a fingerprint held for every
 * pattern of every request in flight stays small.
 */
const MAX_FINGERPRINT_TEXT = 1024;

const isSpace = (char: string): boolean =>
  char === ' ' || char === '\n' || char === '\t' || char === '\r' || char === '\f' || char === '\v';

const isDigit = (char: string | undefined): boolean =>
  char !== undefined && char >= '0' && char <= '9';

const isWordStart = (char: string | undefined): boolean =>
  char !== undefined &&
  ((char >= 'a' && char <= 'z') || (char >= 'A' && char <= 'Z') || char === '_');

const isWordChar = (char: string | undefined): boolean =>
  isWordStart(char) || isDigit(char) || char === '$';

/** cyrb53: a fast 53-bit string hash, enough to tell two long statements apart. */
const hash53 = (text: string): string => {
  let h1 = 0xdeadbeef;
  let h2 = 0x41c6ce57;
  for (let i = 0; i < text.length; i += 1) {
    const code = text.charCodeAt(i);
    h1 = Math.imul(h1 ^ code, 2654435761);
    h2 = Math.imul(h2 ^ code, 1597334677);
  }
  h1 = Math.imul(h1 ^ (h1 >>> 16), 2246822507) ^ Math.imul(h2 ^ (h2 >>> 13), 3266489909);
  h2 = Math.imul(h2 ^ (h2 >>> 16), 2246822507) ^ Math.imul(h1 ^ (h1 >>> 13), 3266489909);
  return (4294967296 * (2097151 & h2) + (h1 >>> 0)).toString(36);
};

/** Where a quoted run that starts at `start` ends, past its closing quote. */
const endOfQuoted = (
  sql: string,
  start: number,
  quote: string,
  backslashEscapes: boolean,
): number => {
  let i = start + 1;
  while (i < sql.length) {
    const char = sql[i];
    if (backslashEscapes && char === '\\') {
      i += 2;
      continue;
    }
    if (char === quote) {
      if (sql[i + 1] === quote) {
        i += 2;
        continue;
      }
      return i + 1;
    }
    i += 1;
  }
  return sql.length;
};

/** `$$…$$` or `$tag$…$tag$`, Postgres's dollar quoting; `undefined` when `start` opens neither. */
const endOfDollarQuoted = (sql: string, start: number): number | undefined => {
  let i = start + 1;
  while (i < sql.length && isWordChar(sql[i]) && sql[i] !== '$') i += 1;
  if (sql[i] !== '$') return undefined;
  const tag = sql.slice(start, i + 1);
  if (tag.length > 2 && isDigit(tag[1])) return undefined;
  const close = sql.indexOf(tag, i + 1);
  return close === -1 ? sql.length : close + tag.length;
};

/** Where a numeric literal starting at `start` ends. */
const endOfNumber = (sql: string, start: number): number => {
  let i = start;
  if (sql[i] === '0' && (sql[i + 1] === 'x' || sql[i + 1] === 'X')) {
    i += 2;
    while (i < sql.length && /[0-9a-fA-F]/.test(sql[i])) i += 1;
    return i;
  }
  while (isDigit(sql[i])) i += 1;
  if (sql[i] === '.' && isDigit(sql[i + 1])) {
    i += 1;
    while (isDigit(sql[i])) i += 1;
  }
  if (
    (sql[i] === 'e' || sql[i] === 'E') &&
    (isDigit(sql[i + 1]) || ((sql[i + 1] === '-' || sql[i + 1] === '+') && isDigit(sql[i + 2])))
  ) {
    i += 2;
    while (isDigit(sql[i])) i += 1;
  }
  return i;
};

/** Each value a statement carries, as one token. */
const tokenise = (sql: string): string => {
  let out = '';
  let pendingSpace = false;
  const emit = (text: string): void => {
    if (pendingSpace && out !== '') out += ' ';
    pendingSpace = false;
    out += text;
  };

  let i = 0;
  while (i < sql.length) {
    const char = sql[i];
    const next = sql[i + 1];

    if (isSpace(char)) {
      pendingSpace = true;
      i += 1;
    } else if (char === '-' && next === '-') {
      const newline = sql.indexOf('\n', i);
      i = newline === -1 ? sql.length : newline + 1;
      pendingSpace = true;
    } else if (char === '/' && next === '*') {
      const close = sql.indexOf('*/', i + 2);
      i = close === -1 ? sql.length : close + 2;
      pendingSpace = true;
    } else if (char === "'") {
      i = endOfQuoted(sql, i, "'", true);
      emit('?');
    } else if (char === '"' || char === '`') {
      const end = endOfQuoted(sql, i, char, false);
      emit(sql.slice(i, end).toLowerCase());
      i = end;
    } else if (char === '$') {
      if (isDigit(next)) {
        i += 1;
        while (isDigit(sql[i])) i += 1;
        emit('?');
      } else {
        const end = endOfDollarQuoted(sql, i);
        if (end === undefined) {
          emit(char);
          i += 1;
        } else {
          emit('?');
          i = end;
        }
      }
    } else if (char === ':' && next === ':') {
      emit('::');
      i += 2;
    } else if (char === ':' && (isWordStart(next) || isDigit(next))) {
      i += 1;
      while (isWordChar(sql[i])) i += 1;
      emit('?');
    } else if (char === '@' && (isWordStart(next) || isDigit(next))) {
      i += 1;
      while (isWordChar(sql[i])) i += 1;
      emit('?');
    } else if (char === '?') {
      i += 1;
      while (isDigit(sql[i])) i += 1;
      emit('?');
    } else if (isDigit(char)) {
      i = endOfNumber(sql, i);
      emit('?');
    } else if (isWordStart(char)) {
      const start = i;
      while (isWordChar(sql[i])) i += 1;
      const word = sql.slice(start, i).toLowerCase();
      emit(word === 'true' || word === 'false' ? '?' : word);
    } else {
      emit(char);
      i += 1;
    }
  }

  return out;
};

/**
 * A statement with its values taken out: what two runs of one query have in
 * common however their values differ.
 *
 * Literals, booleans and every placeholder style (`$1`, `?`, `:name`, `@p0`)
 * become `?`; a list of them in brackets, an `IN` list or a `VALUES` row,
 * becomes one `(?)`, and repeated rows one row; comments go; whitespace is
 * collapsed and the text lowercased. Quoted identifiers are kept, as is
 * `NULL`, which is structure rather than a value. A statement longer than a
 * kilobyte keeps its first kilobyte and a hash of the whole.
 *
 * A string literal's backslash is read as an escape, as MySQL reads it;
 * Postgres reads it as a character unless the string is `E'…'`, so a
 * Postgres literal ending in a backslash runs on to the statement's end.
 * Either way it becomes `?`, and statements are compared after the same rule.
 */
export function sqlFingerprint(sql: string): string {
  const normalised = tokenise(sql)
    .replace(/\(\s+/g, '(')
    .replace(/\s+\)/g, ')')
    .replace(/\s*,\s*/g, ', ')
    .replace(/\(\?(?:, \?)*\)/g, '(?)')
    .replace(/\(\?\)(?:, \(\?\))+/g, '(?)')
    .trim();

  return normalised.length > MAX_FINGERPRINT_TEXT
    ? `${normalised.slice(0, MAX_FINGERPRINT_TEXT)}… #${hash53(normalised)}`
    : normalised;
}

/** How many statements' fingerprints are kept. */
export const FINGERPRINT_CACHE_SIZE = 512;

/** Longer statements are fingerprinted every time rather than kept as keys. */
export const MAX_CACHED_SQL = 4096;

const cache = new Map<string, string>();

/**
 * {@link sqlFingerprint}, remembered by the statement's text.
 *
 * An ORM sends the same parametrised text every time it runs a query, and
 * reading it again cost 5 µs for a 519-character TypeORM SELECT, 21 µs with
 * an `IN` list of 200 and 25 µs at 1.9 KB — on every query inside a request.
 * The most recently used {@link FINGERPRINT_CACHE_SIZE} are kept, each at
 * most {@link MAX_CACHED_SQL} characters, so the memory is bounded however
 * many different statements an application sends.
 */
export function cachedSqlFingerprint(sql: string): string {
  const known = cache.get(sql);
  if (known !== undefined) {
    cache.delete(sql);
    cache.set(sql, known);
    return known;
  }

  const fingerprint = sqlFingerprint(sql);
  if (sql.length <= MAX_CACHED_SQL) {
    if (cache.size >= FINGERPRINT_CACHE_SIZE) {
      const oldest = cache.keys().next();
      if (!oldest.done) cache.delete(oldest.value);
    }
    cache.set(sql, fingerprint);
  }
  return fingerprint;
}

/** How many fingerprints are kept now. */
export const fingerprintCacheSize = (): number => cache.size;
