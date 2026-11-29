/** The SQL dialects NestLens can ask for a plan. */
export type ExplainDialect = 'postgres' | 'mysql' | 'sqlite';

/** Why a recorded statement is not sent to the database to be planned. */
export type RefusalReason =
  | 'not-select'
  | 'writes'
  | 'several-statements'
  | 'line-comment'
  | 'executable-comment'
  | 'backslash-in-quotes'
  | 'unterminated'
  | 'mixed-placeholders';

export interface Placeholders {
  style: 'numbered' | 'positional' | 'none';
  /** The highest `$n`, or how many `?`. */
  count: number;
}

export type Explainable =
  | { ok: true; statement: string; placeholders: Placeholders }
  | { ok: false; reason: RefusalReason };

/**
 * Words that make a statement write, lock or create something, read outside
 * quotes. A statement that begins with SELECT or WITH and holds none of them
 * only reads: a CTE that deletes (`WITH d AS (DELETE …) SELECT`), `SELECT …
 * INTO` a table or a file, and `FOR UPDATE` are each refused by one of them.
 * Each is a reserved word, so a column of that name is quoted, and a quoted
 * name is not read as a word.
 */
const WRITING_WORDS = new Set([
  'insert',
  'update',
  'delete',
  'merge',
  'into',
  'drop',
  'alter',
  'create',
  'truncate',
  'grant',
  'revoke',
  'call',
  'exec',
  'execute',
  'set',
  'attach',
  'detach',
  'pragma',
  'vacuum',
]);

const isSpace = (char: string | undefined): boolean =>
  char === ' ' || char === '\n' || char === '\t' || char === '\r' || char === '\f' || char === '\v';

/**
 * A letter, `_`, or any character outside ASCII: Postgres's scanner
 * (`ident_start` in scan.l) takes every byte from 0x80 up as a letter, so
 * `é$a$` is one identifier there, and has to be one here too.
 */
const isWordStart = (char: string | undefined): boolean =>
  char !== undefined &&
  ((char >= 'a' && char <= 'z') || (char >= 'A' && char <= 'Z') || char === '_' || char > '\x7f');

const isDigit = (char: string | undefined): boolean =>
  char !== undefined && char >= '0' && char <= '9';

/**
 * A character that continues a word. `$` does in every dialect: Postgres
 * (`ident_cont`) and MySQL and SQLite all allow it inside an identifier. So a
 * `$` that follows a letter, a digit, `_`, `$` or a non-ASCII character is
 * part of a name, and only a `$` that starts a token can open a dollar quote
 * — `x$a$` is an identifier, not `x` and a quote. Read the other way, a
 * second statement fitted between two such names was one literal here and
 * three statements to Postgres.
 */
const isWordChar = (char: string | undefined): boolean =>
  isWordStart(char) || isDigit(char) || char === '$';

class Refused extends Error {
  constructor(readonly reason: RefusalReason) {
    super(reason);
  }
}

/** Where a quoted run opened at `start` closes, past its quote. A doubled quote is one character. */
const endOfQuoted = (sql: string, start: number, quote: string): number => {
  for (let i = start + 1; i < sql.length; i += 1) {
    if (sql[i] === '\\') throw new Refused('backslash-in-quotes');
    if (sql[i] !== quote) continue;
    if (sql[i + 1] === quote) {
      i += 1;
      continue;
    }
    return i + 1;
  }
  throw new Refused('unterminated');
};

/** `$$…$$` or `$tag$…$tag$`, or `undefined` when `start` opens neither. */
const endOfDollarQuoted = (sql: string, start: number): number | undefined => {
  let i = start + 1;
  while (isWordStart(sql[i]) || isDigit(sql[i])) i += 1;
  if (sql[i] !== '$' || isDigit(sql[start + 1])) return undefined;
  const tag = sql.slice(start, i + 1);
  const close = sql.indexOf(tag, i + 1);
  if (close === -1) throw new Refused('unterminated');
  return close + tag.length;
};

/**
 * Whether NestLens may ask the database to plan a recorded statement, and the
 * statement to send.
 *
 * Read the way the database reads it: outside quotes, comments and literals,
 * a statement is one SELECT — or a WITH whose parts only select — with at
 * most one trailing `;`. Block comments are taken out of what is sent, so
 * nothing in one runs, and MySQL's executable `/*! … *\/` is refused outright.
 * A line comment is refused: the watcher records a statement on one line, so
 * whatever followed the comment is inside it now. A backslash inside a
 * quoted run is refused, because Postgres and MySQL disagree on whether it
 * escapes the quote — and where a literal ends decides where a `;` is.
 */
export function explainableStatement(sql: string, dialect: ExplainDialect): Explainable {
  // Postgres, on top of reading it: no `;` anywhere but one at the end, not
  // even inside a literal or a quoted name. A statement planned there that
  // needs one is rare, and if the reading below is ever wrong about where a
  // quote ends, a second statement still has no way to start.
  if (dialect === 'postgres' && sql.replace(/;\s*$/, '').includes(';')) {
    return { ok: false, reason: 'several-statements' };
  }

  try {
    return { ok: true, ...scan(sql, dialect) };
  } catch (error) {
    if (error instanceof Refused) return { ok: false, reason: error.reason };
    throw error;
  }
}

const scan = (
  sql: string,
  dialect: ExplainDialect,
): { statement: string; placeholders: Placeholders } => {
  let statement = '';
  let endOfStatement: number | undefined;
  let firstWord: string | undefined;
  let numbered = 0;
  let positional = 0;

  const keep = (from: number, to: number): void => {
    if (endOfStatement !== undefined) throw new Refused('several-statements');
    statement += sql.slice(from, to);
  };

  let i = 0;
  while (i < sql.length) {
    const char = sql[i];
    const next = sql[i + 1];

    if (isSpace(char)) {
      if (
        endOfStatement === undefined &&
        statement !== '' &&
        !isSpace(statement[statement.length - 1])
      ) {
        statement += char;
      }
      i += 1;
    } else if ((char === '-' && next === '-') || (char === '#' && next !== '>' && next !== '-')) {
      throw new Refused('line-comment');
    } else if (char === '/' && next === '*') {
      if (sql[i + 2] === '!') throw new Refused('executable-comment');
      const close = sql.indexOf('*/', i + 2);
      if (close === -1) throw new Refused('unterminated');
      if (
        endOfStatement === undefined &&
        statement !== '' &&
        !isSpace(statement[statement.length - 1])
      ) {
        statement += ' ';
      }
      i = close + 2;
    } else if (char === ';') {
      if (endOfStatement !== undefined) throw new Refused('several-statements');
      endOfStatement = i;
      i += 1;
    } else if (char === "'" || char === '"' || char === '`') {
      const end = endOfQuoted(sql, i, char);
      keep(i, end);
      i = end;
    } else if (char === '$' && dialect === 'postgres') {
      if (isDigit(next)) {
        let end = i + 1;
        while (isDigit(sql[end])) end += 1;
        numbered = Math.max(numbered, Number(sql.slice(i + 1, end)));
        keep(i, end);
        i = end;
      } else {
        const end = endOfDollarQuoted(sql, i) ?? i + 1;
        keep(i, end);
        i = end;
      }
    } else if (char === '?') {
      positional += 1;
      keep(i, i + 1);
      i += 1;
    } else if (isWordStart(char) || (char === '$' && dialect !== 'postgres')) {
      let end = i + 1;
      while (isWordChar(sql[end])) end += 1;
      if (endOfStatement !== undefined) throw new Refused('several-statements');
      const word = sql.slice(i, end).toLowerCase();
      firstWord ??= word;
      if (WRITING_WORDS.has(word)) {
        throw new Refused(firstWord === 'select' || firstWord === 'with' ? 'writes' : 'not-select');
      }
      keep(i, end);
      i = end;
    } else {
      if (firstWord === undefined && char !== '(') firstWord = char;
      keep(i, i + 1);
      i += 1;
    }
  }

  if (firstWord !== 'select' && firstWord !== 'with') throw new Refused('not-select');
  if (numbered > 0 && positional > 0) throw new Refused('mixed-placeholders');

  return {
    statement: statement.trim(),
    placeholders:
      numbered > 0
        ? { style: 'numbered', count: numbered }
        : positional > 0
          ? { style: 'positional', count: positional }
          : { style: 'none', count: 0 },
  };
};
