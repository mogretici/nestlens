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
 * - the contents of a comment, which carries values as readily as a string
 *   does — `/* user=ada@example.com *\/`, sqlcommenter's tags — and keeps its
 *   place as `/* ? *\/`, a line comment (`--`, MySQL's `#`) included, so the
 *   statement still reads right once it is shown on one line.
 *
 * Read in the connection's dialect, because what a statement means depends on
 * it:
 *
 * | Dialect    | `"…"`               | `#`             | `\` in `'…'`    |
 * | ---------- | ------------------- | --------------- | --------------- |
 * | postgres   | an identifier, kept | an operator     | a character     |
 * | sqlite     | an identifier, kept | a character     | a character     |
 * | sqlite-dqs | a string            | a character     | a character     |
 * | mysql      | a string            | opens a comment | an escape       |
 * | unknown    | the rest is `?`     | the rest is `?` | the rest is `?` |
 *
 * `sqlite` is a SQLite built with `SQLITE_DQS=0`, where `"…"` can only be a
 * name: better-sqlite3's, and so Prisma's `@prisma/adapter-better-sqlite3`
 * (measured: `SELECT "x"` is `no such column`). `sqlite-dqs` is one that may
 * still take `"…"` as a string when it names no column — measured on Prisma
 * 6's Rust query engine — and every SQLite driver not measured.
 *
 * Read the other way, MySQL's `WHERE token = "abc123"` was kept as a name,
 * and a quote inside a `#` comment paired with the next one, so the string
 * after it was kept as SQL. A statement of unknown dialect that quotes names
 * with backticks is read as MySQL.
 *
 * Identifiers, keywords and placeholders (`$1`, `?`, `?1`, `@0`, `:name`) are
 * kept. Single pass, linear in the statement. What it cannot read with
 * certainty is not kept: from an unterminated quote or comment, or a token
 * the dialect leaves ambiguous, the rest of the statement is one `?`.
 */
export interface SanitisedSql {
  readonly text: string;
  /** Whether anything was replaced: the text is then not the one that ran. */
  readonly removed: boolean;
}

/** The SQL a connection speaks, where the watcher knows it. */
export type SqlDialect = 'postgres' | 'mysql' | 'sqlite' | 'sqlite-dqs';

const isDigit = (char: string | undefined): boolean =>
  char !== undefined && char >= '0' && char <= '9';

const isWordStart = (char: string | undefined): boolean =>
  char !== undefined &&
  ((char >= 'a' && char <= 'z') || (char >= 'A' && char <= 'Z') || char === '_' || char > '\x7f');

const isWordChar = (char: string | undefined): boolean =>
  isWordStart(char) || isDigit(char) || char === '$';

const isHexDigit = (char: string | undefined): boolean =>
  char !== undefined && /[0-9a-fA-F]/.test(char);

/** How a backslash inside `'…'` is read: escaping the next character, as itself, or not knowable. */
type Backslash = 'escape' | 'character' | 'unknown';

/** Where a `'…'` opened at `start` closes, past it; `undefined` if it never does or cannot be read. */
const endOfString = (sql: string, start: number, backslash: Backslash): number | undefined => {
  for (let i = start + 1; i < sql.length; i += 1) {
    const char = sql[i];
    if (char === '\\') {
      if (backslash === 'unknown') return undefined;
      if (backslash === 'escape') i += 1;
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
const endOfQuoted = (
  sql: string,
  start: number,
  quote: string,
  escapes = false,
): number | undefined => {
  for (let i = start + 1; i < sql.length; i += 1) {
    if (escapes && sql[i] === '\\') {
      i += 1;
      continue;
    }
    if (sql[i] !== quote) continue;
    if (sql[i + 1] === quote) {
      i += 1;
      continue;
    }
    return i + 1;
  }
  return undefined;
};

const STRING_PREFIXES = new Set(['E', 'e', 'N', 'n', 'X', 'x', 'B', 'b']);

export function removeSqlLiterals(sql: string, dialect?: SqlDialect): SanitisedSql {
  const read: SqlDialect | undefined = dialect ?? (sql.includes('`') ? 'mysql' : undefined);
  const backslash: Backslash =
    read === 'mysql' ? 'escape' : read === undefined ? 'unknown' : 'character';
  let out = '';
  let removed = false;
  let i = 0;

  const literal = (end: number): void => {
    out += '?';
    removed = true;
    i = end;
  };
  /**
   * A comment, kept where it was with nothing in it, always as `/* ? *\/`. The
   * recorded statement is shown on one line, and a line comment there — `-- ?`,
   * `# ?` — read as if everything after it were commented out. A line comment
   * is replaced even when empty, for the same reason; the newline that ended it
   * stays.
   */
  const comment = (open: string, contentEnd: number, close: string): void => {
    const content = sql.slice(i + open.length, contentEnd);
    if (close !== '' && content.trim() === '') {
      out += sql.slice(i, contentEnd + close.length);
    } else {
      out += '/* ? */';
      removed = true;
    }
    i = contentEnd + close.length;
  };
  /** Nothing past here can be told apart from a value. */
  const giveUp = (): SanitisedSql => ({ text: `${out}?`, removed: true });

  while (i < sql.length) {
    const char = sql.charAt(i);
    const next = sql[i + 1];

    if (char === '-' && next === '-') {
      const end = sql.indexOf('\n', i);
      comment('--', end === -1 ? sql.length : end, '');
    } else if (char === '#' && (read === 'mysql' || read === undefined)) {
      if (read === undefined) return giveUp();
      const end = sql.indexOf('\n', i);
      comment('#', end === -1 ? sql.length : end, '');
    } else if (char === '/' && next === '*') {
      const end = sql.indexOf('*/', i + 2);
      if (end === -1) return giveUp();
      comment('/*', end, '*/');
    } else if (char === "'") {
      const end = endOfString(sql, i, backslash);
      if (end === undefined) return giveUp();
      literal(end);
    } else if (STRING_PREFIXES.has(char) && next === "'" && !isWordChar(sql[i - 1])) {
      const end = endOfString(sql, i + 1, char === 'E' || char === 'e' ? 'escape' : backslash);
      if (end === undefined) return giveUp();
      literal(end);
    } else if (char === '"') {
      if (read === undefined) return giveUp();
      const end = endOfQuoted(sql, i, '"', read === 'mysql');
      if (end === undefined) return giveUp();
      if (read === 'postgres' || read === 'sqlite') {
        out += sql.slice(i, end);
        i = end;
      } else {
        literal(end);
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
 * {@link removeSqlLiterals}, remembered by the statement's text and dialect:
 * an ORM sends the same text every time it runs a query, and sanitising a
 * 400-character Prisma SELECT again cost 13 µs, on every query outside
 * development. The most recently used {@link SANITISED_SQL_CACHE_SIZE} are
 * kept, each at most 4096 characters.
 */
export function cachedRemoveSqlLiterals(sql: string, dialect?: SqlDialect): SanitisedSql {
  const key = `${dialect ?? ''}\u0000${sql}`;
  const known = cache.get(key);
  if (known !== undefined) {
    cache.delete(key);
    cache.set(key, known);
    return known;
  }

  const sanitised = removeSqlLiterals(sql, dialect);
  if (sql.length <= MAX_CACHED_SQL) {
    if (cache.size >= SANITISED_SQL_CACHE_SIZE) {
      const oldest = cache.keys().next();
      if (!oldest.done) cache.delete(oldest.value);
    }
    cache.set(key, sanitised);
  }
  return sanitised;
}

/** How many statements' sanitised text is kept now. */
export const sanitisedSqlCacheSize = (): number => cache.size;
