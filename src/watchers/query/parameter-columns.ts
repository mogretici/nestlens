/**
 * The column each parameter of a statement is bound to, where the SQL says.
 *
 * A statement's parameters are positional — `["a@b.c", "$2b$10$…"]` — so a
 * masking term, which matches a name, had nothing to match, and every value
 * was stored as the application sent it. The SQL an ORM writes names the
 * column beside each placeholder in a handful of shapes, and that name is
 * what a term can be matched against:
 *
 * ```text
 * "User"."email" = $1            comparisons, either way round, LIKE and ILIKE
 * "id" IN ($1, $2)   = ANY($1)   lists, and ANY / ALL / SOME
 * "born" BETWEEN ? AND ?
 * INSERT INTO "user" ("email", "password") VALUES ($1, $2), ($3, $4)
 * SET "password" = $1::text      a cast after the placeholder
 * ```
 *
 * A placeholder anywhere else — inside a function call, behind a JSON
 * operator, a `LIMIT` — is not attributed. The caller masks those whenever
 * the statement mentions a sensitive name, which is why every name the
 * statement mentions is listed too. A statement this cannot read the way the
 * database does (an unterminated quote or comment, placeholders of two styles,
 * named placeholders) or one past {@link MAX_READ_SQL} attributes nothing and
 * is `complete: false`, with its words as the names.
 */
export interface StatementRead {
  /** For each zero-based parameter index, the columns it is bound to. */
  readonly columns: ReadonlyMap<number, readonly string[]>;
  /** Every identifier the statement mentions, and every key-like string literal. */
  readonly names: readonly string[];
  /** The tables it reads or writes: the name after FROM, JOIN, INTO and UPDATE. */
  readonly tables: readonly string[];
  /** How many distinct placeholders it has; meaningful only when `complete`. */
  readonly placeholders: number;
  /** Whether it was read; when not, nothing is attributed. */
  readonly complete: boolean;
}

/**
 * Past this length a statement is not read but scanned for words, which is
 * cheaper and attributes nothing — so the caller masks every value of one
 * that mentions a sensitive name. A bulk INSERT of 2,000 rows is 45,000
 * characters.
 */
export const MAX_READ_SQL = 64 * 1024;

const WORD = /[A-Za-z_\u0080-\uffff][A-Za-z0-9_$\u0080-\uffff]*/g;

const unread = (sql: string): StatementRead => ({
  columns: new Map(),
  names: [...new Set(sql.match(WORD) ?? [])],
  tables: [],
  placeholders: 0,
  complete: false,
});

export function parameterColumns(sql: string): StatementRead {
  if (sql.length > MAX_READ_SQL) return unread(sql);
  const read = tokenize(sql);
  if (!read) return unread(sql);

  const { tokens } = read;
  const columns = new Map<number, string[]>();
  const name = (index: number, column: string): void => {
    const names = columns.get(index) ?? [];
    if (!names.includes(column)) names.push(column);
    columns.set(index, names);
  };

  const lists = readLists(tokens);
  nameComparisons(tokens, name);
  nameLists(tokens, lists, name);
  nameInsertValues(tokens, lists, name);

  return {
    columns,
    names: [...read.names],
    tables: tablesOf(tokens),
    placeholders: read.placeholders.size,
    complete: true,
  };
}

/** How many statements' columns are kept. */
export const PARAMETER_COLUMNS_CACHE_SIZE = 512;

/** Longer statements are read every time rather than kept as keys. */
const MAX_CACHED_SQL = 4096;

const cache = new Map<string, StatementRead>();

/**
 * {@link parameterColumns}, remembered by the statement's text, as the query
 * watcher's fingerprints are: an ORM sends the same text every time it runs a
 * query, and reading a 400-character Prisma SELECT again cost 6 µs. The most
 * recently used {@link PARAMETER_COLUMNS_CACHE_SIZE} are kept, each at most
 * 4096 characters.
 */
export function cachedParameterColumns(sql: string): StatementRead {
  const known = cache.get(sql);
  if (known !== undefined) {
    cache.delete(sql);
    cache.set(sql, known);
    return known;
  }

  const read = parameterColumns(sql);
  if (sql.length <= MAX_CACHED_SQL) {
    if (cache.size >= PARAMETER_COLUMNS_CACHE_SIZE) {
      const oldest = cache.keys().next();
      if (!oldest.done) cache.delete(oldest.value);
    }
    cache.set(sql, read);
  }
  return read;
}

/** How many statements' columns are kept now. */
export const parameterColumnsCacheSize = (): number => cache.size;

type Token =
  /** A word, or a quoted identifier; a qualified name is its last part. */
  | { kind: 'name'; value: string; quoted: boolean }
  | { kind: 'placeholder'; index: number }
  | { kind: 'operator'; value: string }
  | { kind: 'punctuation'; value: '(' | ')' | ',' | '::' }
  /** A literal, a number, an operator that is not a comparison, anything else. */
  | { kind: 'other' };

type Name = (index: number, column: string) => void;

const KEY_LIKE = /^[A-Za-z_][A-Za-z0-9_$-]{0,63}$/;

const COMPARISONS = new Set(['=', '<>', '!=', '<', '>', '<=', '>=', '<=>']);
const OPERATOR_CHARS = new Set(['<', '>', '=', '!']);

const isSpace = (char: string | undefined): boolean =>
  char === ' ' || char === '\n' || char === '\t' || char === '\r' || char === '\f' || char === '\v';

const isDigit = (char: string | undefined): boolean =>
  char !== undefined && char >= '0' && char <= '9';

const isWordStart = (char: string | undefined): boolean =>
  char !== undefined &&
  ((char >= 'a' && char <= 'z') || (char >= 'A' && char <= 'Z') || char === '_' || char > '\x7f');

const isWordChar = (char: string | undefined): boolean =>
  isWordStart(char) || isDigit(char) || char === '$';

/** Where a run quoted by `close` ends, past it; a doubled `close` is one character. */
const endOfQuoted = (sql: string, start: number, close: string): number | undefined => {
  for (let i = start + 1; i < sql.length; i += 1) {
    if (sql[i] !== close) continue;
    if (sql[i + 1] === close) {
      i += 1;
      continue;
    }
    return i + 1;
  }
  return undefined;
};

/** The digits from `start`, and where they end. */
const digitsFrom = (sql: string, start: number): { value: number; end: number } => {
  let end = start;
  while (isDigit(sql[end])) end += 1;
  return { value: Number(sql.slice(start, end)), end };
};

/**
 * The statement as tokens, with each qualified name reduced to its last part,
 * or `undefined` when it cannot be read with confidence.
 */
const tokenize = (
  sql: string,
): { tokens: Token[]; names: Set<string>; placeholders: Set<number> } | undefined => {
  const tokens: Token[] = [];
  const names = new Set<string>();
  const placeholders = new Set<number>();
  let style: 'dollar' | 'question' | 'at' | undefined;
  /** The highest `?` number given so far, as SQLite numbers a bare `?` after it. */
  let lastQuestion = 0;

  const placeholder = (kind: typeof style, index: number): boolean => {
    if (style !== undefined && style !== kind) return false;
    style = kind;
    placeholders.add(index);
    tokens.push({ kind: 'placeholder', index });
    return true;
  };

  let i = 0;
  while (i < sql.length) {
    const char = sql[i];
    const next = sql[i + 1];

    if (isSpace(char)) {
      i += 1;
    } else if (char === '-' && next === '-') {
      const end = sql.indexOf('\n', i);
      i = end === -1 ? sql.length : end + 1;
    } else if (char === '/' && next === '*') {
      const end = sql.indexOf('*/', i + 2);
      if (end === -1) return undefined;
      i = end + 2;
    } else if (char === "'") {
      const end = endOfQuoted(sql, i, "'");
      if (end === undefined) return undefined;
      // `data->>'password'`: a key, named in a literal.
      const literal = sql.slice(i + 1, end - 1);
      if (KEY_LIKE.test(literal)) names.add(literal);
      tokens.push({ kind: 'other' });
      i = end;
    } else if (char === '"' || char === '`' || char === '[') {
      const close = char === '[' ? ']' : char;
      const end = endOfQuoted(sql, i, close);
      if (end === undefined) return undefined;
      const value = sql
        .slice(i + 1, end - 1)
        .split(`${close}${close}`)
        .join(close);
      names.add(value);
      tokens.push({ kind: 'name', value, quoted: true });
      i = end;
    } else if (char === '$' && isDigit(next)) {
      const { value, end } = digitsFrom(sql, i + 1);
      if (!placeholder('dollar', value - 1)) return undefined;
      i = end;
    } else if (char === '$') {
      // `$$…$$` or `$tag$…$tag$`, a Postgres string; anything else — a
      // SQLite `$name` — is a named placeholder, which has no position.
      let tagEnd = i + 1;
      while (isWordStart(sql[tagEnd]) || isDigit(sql[tagEnd])) tagEnd += 1;
      if (sql[tagEnd] !== '$') return undefined;
      const tag = sql.slice(i, tagEnd + 1);
      const close = sql.indexOf(tag, tagEnd + 1);
      if (close === -1) return undefined;
      tokens.push({ kind: 'other' });
      i = close + tag.length;
    } else if (char === '?') {
      if (isDigit(next)) {
        const { value, end } = digitsFrom(sql, i + 1);
        lastQuestion = Math.max(lastQuestion, value);
        if (!placeholder('question', value - 1)) return undefined;
        i = end;
      } else {
        lastQuestion += 1;
        if (!placeholder('question', lastQuestion - 1)) return undefined;
        i += 1;
      }
    } else if (char === '@' && isDigit(next)) {
      const { value, end } = digitsFrom(sql, i + 1);
      if (!placeholder('at', value)) return undefined;
      i = end;
    } else if ((char === '@' || char === ':') && isWordStart(next)) {
      // `@name`, `:name`: named, and a name has no position to map.
      return undefined;
    } else if (char === ':' && next === ':') {
      tokens.push({ kind: 'punctuation', value: '::' });
      i += 2;
    } else if (char === '(' || char === ')' || char === ',') {
      tokens.push({ kind: 'punctuation', value: char });
      i += 1;
    } else if (char === '.') {
      // A qualifier: `"public"."User"."email"` is the column `email`.
      const previous = tokens[tokens.length - 1];
      if (previous?.kind === 'name') tokens.pop();
      i += 1;
    } else if (OPERATOR_CHARS.has(char)) {
      let end = i;
      while (OPERATOR_CHARS.has(sql[end])) end += 1;
      const value = sql.slice(i, end);
      tokens.push(COMPARISONS.has(value) ? { kind: 'operator', value } : { kind: 'other' });
      i = end;
    } else if (isWordStart(char)) {
      let end = i + 1;
      while (isWordChar(sql[end])) end += 1;
      const value = sql.slice(i, end);
      names.add(value);
      tokens.push({ kind: 'name', value, quoted: false });
      i = end;
    } else if (isDigit(char)) {
      let end = i + 1;
      while (isWordChar(sql[end]) || sql[end] === '.') end += 1;
      tokens.push({ kind: 'other' });
      i = end;
    } else {
      tokens.push({ kind: 'other' });
      i += 1;
    }
  }

  return { tokens, names, placeholders };
};

/** Whether a token is the bare keyword `word`, in any case. */
const isKeyword = (
  token: Token | undefined,
  word: string,
): token is Extract<Token, { kind: 'name' }> =>
  token?.kind === 'name' && !token.quoted && token.value.toUpperCase() === word;

const isPunctuation = (token: Token | undefined, value: string): boolean =>
  token?.kind === 'punctuation' && token.value === value;

/** The column a token names: a name that is not a function being called. */
const columnAt = (tokens: Token[], index: number): string | undefined => {
  const token = tokens[index];
  if (token?.kind !== 'name' || isPunctuation(tokens[index + 1], '(')) return undefined;
  return token.value;
};

/** Where a comparison that ends at `end` starts: `=`, `LIKE`, `NOT ILIKE`; -1 if none does. */
const comparisonEndingAt = (tokens: Token[], end: number): number => {
  const token = tokens[end];
  if (token?.kind === 'operator') return end;
  if (isKeyword(token, 'LIKE') || isKeyword(token, 'ILIKE')) {
    return isKeyword(tokens[end - 1], 'NOT') ? end - 1 : end;
  }
  return -1;
};

/** Where a comparison that starts at `start` ends; -1 if none does. */
const comparisonStartingAt = (tokens: Token[], start: number): number => {
  const token = tokens[start];
  if (token?.kind === 'operator') return start;
  if (isKeyword(token, 'LIKE') || isKeyword(token, 'ILIKE')) return start;
  if (isKeyword(token, 'NOT')) {
    const next = tokens[start + 1];
    return isKeyword(next, 'LIKE') || isKeyword(next, 'ILIKE') ? start + 1 : -1;
  }
  return -1;
};

/** Past a `::type` cast after `index`, if there is one. */
const afterCast = (tokens: Token[], index: number): number =>
  isPunctuation(tokens[index + 1], '::') && tokens[index + 2]?.kind === 'name' ? index + 2 : index;

const TABLE_KEYWORDS = ['FROM', 'JOIN', 'INTO', 'UPDATE'];

/** The name after each FROM, JOIN, INTO and UPDATE, a qualified one by its last part. */
const tablesOf = (tokens: Token[]): string[] => {
  const tables = new Set<string>();
  tokens.forEach((token, index) => {
    const next = tokens[index + 1];
    if (next?.kind !== 'name') return;
    if (TABLE_KEYWORDS.some((keyword) => isKeyword(token, keyword))) tables.add(next.value);
  });
  return [...tables];
};

/** `column = ?`, `? = column`, `column BETWEEN ? AND ?`. */
const nameComparisons = (tokens: Token[], name: Name): void => {
  tokens.forEach((token, index) => {
    if (token.kind !== 'placeholder') return;

    const before = comparisonEndingAt(tokens, index - 1);
    const left = before === -1 ? undefined : columnAt(tokens, before - 1);
    if (left !== undefined) name(token.index, left);

    const after = comparisonStartingAt(tokens, afterCast(tokens, index) + 1);
    const right = after === -1 || before !== -1 ? undefined : columnAt(tokens, after + 1);
    if (right !== undefined) name(token.index, right);

    // A row count, not data: attributed so a sensitive statement keeps it.
    const previous = tokens[index - 1];
    if (isKeyword(previous, 'LIMIT') || isKeyword(previous, 'OFFSET')) {
      name(token.index, previous.value.toUpperCase());
    }

    if (isKeyword(tokens[index - 1], 'BETWEEN')) {
      const column = columnAt(tokens, index - 2);
      if (column !== undefined) name(token.index, column);
    }
    if (
      isKeyword(tokens[index - 1], 'AND') &&
      tokens[index - 2]?.kind === 'placeholder' &&
      isKeyword(tokens[index - 3], 'BETWEEN')
    ) {
      const column = columnAt(tokens, index - 4);
      if (column !== undefined) name(token.index, column);
    }
  });
};

/** What one element of a parenthesised list is, when it is simple enough to say. */
type Element = { kind: 'placeholder'; index: number } | { kind: 'name'; value: string } | undefined;

interface List {
  readonly elements: readonly Element[];
  /** The index past its `)`. */
  readonly end: number;
}

/** A list being read: its elements so far, and the first tokens of the current one. */
interface OpenList {
  readonly open: number;
  readonly elements: Element[];
  current: Token[];
  /** Tokens in the current element, which may be more than `current` keeps. */
  length: number;
}

/** A placeholder alone or with a cast, or a name alone. */
const elementOf = ({ current, length }: OpenList): Element => {
  const [first, second, third] = current;
  if (length === 1 && first?.kind === 'placeholder')
    return { kind: 'placeholder', index: first.index };
  if (length === 1 && first?.kind === 'name') return { kind: 'name', value: first.value };
  if (
    length === 3 &&
    first?.kind === 'placeholder' &&
    isPunctuation(second, '::') &&
    third?.kind === 'name'
  ) {
    return { kind: 'placeholder', index: first.index };
  }
  return undefined;
};

/**
 * Every closed parenthesised list, by the index of its `(`, read in one pass.
 *
 * Read once per `(` that opened a list, a list was walked to its end each
 * time — quadratic in nesting, and in a run of `(` that never closes: 5,000
 * nested `IN (` took 470 ms and 20,000 unclosed ones 8.3 s.
 */
const readLists = (tokens: Token[]): Map<number, List> => {
  const lists = new Map<number, List>();
  const stack: OpenList[] = [];

  const add = (token: Token): void => {
    const top = stack[stack.length - 1];
    if (!top) return;
    top.length += 1;
    if (top.current.length < 3) top.current.push(token);
  };

  tokens.forEach((token, index) => {
    if (isPunctuation(token, '(')) {
      add(token);
      stack.push({ open: index, elements: [], current: [], length: 0 });
    } else if (isPunctuation(token, ')')) {
      const list = stack.pop();
      if (!list) return;
      list.elements.push(elementOf(list));
      lists.set(list.open, { elements: list.elements, end: index + 1 });
    } else if (isPunctuation(token, ',')) {
      const top = stack[stack.length - 1];
      if (!top) return;
      top.elements.push(elementOf(top));
      top.current = [];
      top.length = 0;
    } else {
      add(token);
    }
  });

  return lists;
};

/** `column IN (?, ?)`, `column NOT IN (…)`, `column = ANY(?)`. */
const nameLists = (tokens: Token[], lists: Map<number, List>, name: Name): void => {
  for (const [open, list] of lists) {
    let column: string | undefined;
    const keyword = tokens[open - 1];
    if (isKeyword(keyword, 'IN')) {
      column = columnAt(tokens, isKeyword(tokens[open - 2], 'NOT') ? open - 3 : open - 2);
    } else if (
      isKeyword(keyword, 'ANY') ||
      isKeyword(keyword, 'ALL') ||
      isKeyword(keyword, 'SOME')
    ) {
      const comparison = comparisonEndingAt(tokens, open - 2);
      column = comparison === -1 ? undefined : columnAt(tokens, comparison - 1);
    }
    if (column === undefined) continue;

    for (const element of list.elements) {
      if (element?.kind === 'placeholder') name(element.index, column);
    }
  }
};

/** `INSERT INTO t (a, b) VALUES (?, ?), (?, ?)`: each value by its column's position. */
const nameInsertValues = (tokens: Token[], lists: Map<number, List>, name: Name): void => {
  const first = tokens[0];
  if (!isKeyword(first, 'INSERT') && !isKeyword(first, 'REPLACE')) return;

  // `INSERT OR IGNORE INTO`, `INSERT IGNORE INTO`, `INSERT LOW_PRIORITY INTO`.
  const into = tokens.findIndex((token, index) => index <= 3 && isKeyword(token, 'INTO'));
  if (into === -1 || tokens[into + 1]?.kind !== 'name') return;

  const columnList = lists.get(into + 2);
  if (!columnList) return;
  const columns = columnList.elements.map((element) =>
    element?.kind === 'name' ? element.value : undefined,
  );

  let at = columnList.end;
  if (!isKeyword(tokens[at], 'VALUES')) return;
  at += 1;

  for (let row = lists.get(at); row; row = lists.get(at)) {
    row.elements.forEach((element, position) => {
      const column = columns[position];
      if (element?.kind === 'placeholder' && column !== undefined) name(element.index, column);
    });

    at = row.end;
    if (!isPunctuation(tokens[at], ',')) return;
    at += 1;
  }
};
