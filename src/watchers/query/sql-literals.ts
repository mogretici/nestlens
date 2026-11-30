/**
 * A statement with every literal it carries replaced by `?`.
 *
 * Where a query's parameters are not recorded, a value written into the SQL
 * itself — `WHERE email = 'ada@example.com'` in a raw query, a migration's
 * data, an ORM's inlined `LIMIT 10` — was still stored with the statement.
 * OpenTelemetry's database conventions record `db.query.text` with each
 * literal replaced by a placeholder; this is that sanitisation:
 *
 * - strings: `'…'` with `''` doubled, `N'…'`, `X'…'`, `B'…'`, `E'…'` with its
 *   backslash escapes, and Postgres's `$$…$$` and `$tag$…$tag$`;
 * - numbers: `42`, `3.5e2`, `0x1F` — a sign before one is kept;
 * - a double-quoted run, where it cannot be a name: always in a statement that
 *   quotes names with backticks (MySQL, where `"…"` is a string), and
 *   otherwise when its content is not an identifier (`"ada@example.com"`).
 *
 * Identifiers, keywords, placeholders (`$1`, `?`, `?1`, `@0`, `:name`) and
 * comments are kept, and a quote inside a comment is not read as one. Single
 * pass, linear in the statement.
 *
 * What it cannot read with certainty is not kept: from an unterminated quote
 * or comment, or a backslash inside a plain `'…'` — which Postgres takes as a
 * character and MySQL as an escape, so where that string ends is a guess —
 * the rest of the statement is one `?`.
 */
export interface SanitisedSql {
  readonly text: string;
  /** Whether anything was replaced: the text is then not the one that ran. */
  readonly removed: boolean;
}

const isDigit = (char: string | undefined): boolean =>
  char !== undefined && char >= '0' && char <= '9';

const isWordStart = (char: string | undefined): boolean =>
  char !== undefined &&
  ((char >= 'a' && char <= 'z') || (char >= 'A' && char <= 'Z') || char === '_' || char > '\x7f');

const isWordChar = (char: string | undefined): boolean =>
  isWordStart(char) || isDigit(char) || char === '$';

const isHexDigit = (char: string | undefined): boolean =>
  char !== undefined && /[0-9a-fA-F]/.test(char);

const IDENTIFIER = /^[A-Za-z_\u0080-￿][A-Za-z0-9_$\u0080-￿]*$/;

/** Where a `'…'` opened at `start` closes, past it; `undefined` if it never does or cannot be read. */
const endOfString = (sql: string, start: number, escapes: boolean): number | undefined => {
  for (let i = start + 1; i < sql.length; i += 1) {
    const char = sql[i];
    if (char === '\\') {
      if (!escapes) return undefined;
      i += 1;
      continue;
    }
    if (char !== "'") continue;
    if (sql[i + 1] === "'") {
      i += 1;
      continue;
    }
    return i + 1;
  }
  return undefined;
};

/** Where a run quoted by `quote`, doubled to escape, closes; `undefined` if it never does. */
const endOfQuoted = (sql: string, start: number, quote: string): number | undefined => {
  for (let i = start + 1; i < sql.length; i += 1) {
    if (sql[i] !== quote) continue;
    if (sql[i + 1] === quote) {
      i += 1;
      continue;
    }
    return i + 1;
  }
  return undefined;
};

export function removeSqlLiterals(sql: string): SanitisedSql {
  const backticks = sql.includes('`');
  let out = '';
  let removed = false;
  let i = 0;

  const literal = (end: number): void => {
    out += '?';
    removed = true;
    i = end;
  };
  /** Nothing past here can be told apart from a value. */
  const giveUp = (): SanitisedSql => ({ text: `${out}?`, removed: true });

  while (i < sql.length) {
    const char = sql.charAt(i);
    const next = sql[i + 1];

    if (char === '-' && next === '-') {
      const end = sql.indexOf('\n', i);
      const stop = end === -1 ? sql.length : end;
      out += sql.slice(i, stop);
      i = stop;
    } else if (char === '/' && next === '*') {
      const end = sql.indexOf('*/', i + 2);
      if (end === -1) return giveUp();
      out += sql.slice(i, end + 2);
      i = end + 2;
    } else if (char === "'") {
      const end = endOfString(sql, i, false);
      if (end === undefined) return giveUp();
      literal(end);
    } else if (
      (char === 'E' ||
        char === 'e' ||
        char === 'N' ||
        char === 'n' ||
        char === 'X' ||
        char === 'x' ||
        char === 'B' ||
        char === 'b') &&
      next === "'" &&
      !isWordChar(sql[i - 1])
    ) {
      const end = endOfString(sql, i + 1, char === 'E' || char === 'e');
      if (end === undefined) return giveUp();
      literal(end);
    } else if (char === '"') {
      const end = endOfQuoted(sql, i, '"');
      if (end === undefined) return giveUp();
      const content = sql.slice(i + 1, end - 1);
      if (backticks || !IDENTIFIER.test(content)) {
        literal(end);
      } else {
        out += sql.slice(i, end);
        i = end;
      }
    } else if (char === '`') {
      const end = endOfQuoted(sql, i, '`');
      if (end === undefined) return giveUp();
      out += sql.slice(i, end);
      i = end;
    } else if (char === '$' && isDigit(next)) {
      let end = i + 1;
      while (isDigit(sql[end])) end += 1;
      out += sql.slice(i, end);
      i = end;
    } else if (char === '$' && (next === '$' || isWordStart(next))) {
      let tagEnd = i + 1;
      while (isWordStart(sql[tagEnd]) || isDigit(sql[tagEnd])) tagEnd += 1;
      if (sql[tagEnd] !== '$') {
        // `$name`, a named placeholder.
        out += sql.slice(i, tagEnd);
        i = tagEnd;
        continue;
      }
      const tag = sql.slice(i, tagEnd + 1);
      const close = sql.indexOf(tag, tagEnd + 1);
      if (close === -1) return giveUp();
      literal(close + tag.length);
    } else if ((char === '?' || char === '@') && isDigit(next)) {
      let end = i + 1;
      while (isDigit(sql[end])) end += 1;
      out += sql.slice(i, end);
      i = end;
    } else if (isWordStart(char)) {
      let end = i + 1;
      while (isWordChar(sql[end])) end += 1;
      out += sql.slice(i, end);
      i = end;
    } else if (isDigit(char) || (char === '.' && isDigit(next) && !isWordChar(sql[i - 1]))) {
      let end = i;
      if (char === '0' && (next === 'x' || next === 'X') && isHexDigit(sql[i + 2])) {
        end = i + 2;
        while (isHexDigit(sql[end])) end += 1;
      } else {
        while (isDigit(sql[end])) end += 1;
        if (sql[end] === '.') {
          end += 1;
          while (isDigit(sql[end])) end += 1;
        }
        if (
          (sql[end] === 'e' || sql[end] === 'E') &&
          (isDigit(sql[end + 1]) ||
            ((sql[end + 1] === '+' || sql[end + 1] === '-') && isDigit(sql[end + 2])))
        ) {
          end += 2;
          while (isDigit(sql[end])) end += 1;
        }
      }
      literal(end);
    } else {
      out += char;
      i += 1;
    }
  }

  return { text: out, removed };
}

/** How many statements' sanitised text is kept. */
export const SANITISED_SQL_CACHE_SIZE = 512;

/** Longer statements are sanitised every time rather than kept as keys. */
const MAX_CACHED_SQL = 4096;

const cache = new Map<string, SanitisedSql>();

/**
 * {@link removeSqlLiterals}, remembered by the statement's text: an ORM sends
 * the same text every time it runs a query, and sanitising a 400-character
 * Prisma SELECT again cost 13 µs, on every query outside development. The
 * most recently used {@link SANITISED_SQL_CACHE_SIZE} are kept, each at most
 * 4096 characters.
 */
export function cachedRemoveSqlLiterals(sql: string): SanitisedSql {
  const known = cache.get(sql);
  if (known !== undefined) {
    cache.delete(sql);
    cache.set(sql, known);
    return known;
  }

  const sanitised = removeSqlLiterals(sql);
  if (sql.length <= MAX_CACHED_SQL) {
    if (cache.size >= SANITISED_SQL_CACHE_SIZE) {
      const oldest = cache.keys().next();
      if (!oldest.done) cache.delete(oldest.value);
    }
    cache.set(sql, sanitised);
  }
  return sanitised;
}

/** How many statements' sanitised text is kept now. */
export const sanitisedSqlCacheSize = (): number => cache.size;
