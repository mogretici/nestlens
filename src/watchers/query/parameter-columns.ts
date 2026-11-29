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
 * operator, a `LIMIT` — is not named, and so is not masked by name. A
 * statement this cannot read the way the database does (an unterminated
 * quote or comment, placeholders of two styles, named placeholders) names
 * nothing at all: guessing is how a value would end up under the wrong name.
 *
 * Returns, for each zero-based parameter index, the columns it is bound to.
 */
export function parameterColumns(sql: string): Map<number, string[]> {
  const columns = new Map<number, string[]>();
  const tokens = tokenize(sql);
  if (!tokens) return columns;

  const name = (index: number, column: string): void => {
    const names = columns.get(index) ?? [];
    if (!names.includes(column)) names.push(column);
    columns.set(index, names);
  };

  nameComparisons(tokens, name);
  nameLists(tokens, name);
  nameInsertValues(tokens, name);

  return columns;
}

/** How many statements' columns are kept. */
export const PARAMETER_COLUMNS_CACHE_SIZE = 512;

/** Longer statements are read every time rather than kept as keys. */
const MAX_CACHED_SQL = 4096;

const cache = new Map<string, ReadonlyMap<number, readonly string[]>>();

/**
 * {@link parameterColumns}, remembered by the statement's text, as the query
 * watcher's fingerprints are: an ORM sends the same text every time it runs a
 * query, and reading a 400-character Prisma SELECT again cost 6 µs. The most
 * recently used {@link PARAMETER_COLUMNS_CACHE_SIZE} are kept, each at most
 * 4096 characters.
 */
export function cachedParameterColumns(sql: string): ReadonlyMap<number, readonly string[]> {
  const known = cache.get(sql);
  if (known !== undefined) {
    cache.delete(sql);
    cache.set(sql, known);
    return known;
  }

  const columns = parameterColumns(sql);
  if (sql.length <= MAX_CACHED_SQL) {
    if (cache.size >= PARAMETER_COLUMNS_CACHE_SIZE) {
      const oldest = cache.keys().next();
      if (!oldest.done) cache.delete(oldest.value);
    }
    cache.set(sql, columns);
  }
  return columns;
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
const tokenize = (sql: string): Token[] | undefined => {
  const tokens: Token[] = [];
  let style: 'dollar' | 'question' | 'at' | undefined;
  /** The highest `?` number given so far, as SQLite numbers a bare `?` after it. */
  let lastQuestion = 0;

  const placeholder = (kind: typeof style, index: number): boolean => {
    if (style !== undefined && style !== kind) return false;
    style = kind;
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
      tokens.push({ kind: 'name', value: sql.slice(i, end), quoted: false });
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

  return tokens;
};

/** Whether a token is the bare keyword `word`, in any case. */
const isKeyword = (token: Token | undefined, word: string): boolean =>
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

/**
 * The elements of the parenthesised list opening at `open`, each a run of
 * tokens, and the index past its `)`; `undefined` if it never closes.
 */
const listAt = (
  tokens: Token[],
  open: number,
): { elements: Token[][]; end: number } | undefined => {
  const elements: Token[][] = [[]];
  let depth = 0;

  for (let i = open + 1; i < tokens.length; i += 1) {
    const token = tokens[i];
    if (isPunctuation(token, '(')) depth += 1;
    if (isPunctuation(token, ')')) {
      if (depth === 0) return { elements, end: i + 1 };
      depth -= 1;
    }
    if (depth === 0 && isPunctuation(token, ',')) {
      elements.push([]);
      continue;
    }
    elements[elements.length - 1]?.push(token);
  }

  return undefined;
};

/** The placeholder an element is, alone or with a cast; `undefined` if it is anything else. */
const placeholderOf = (element: Token[]): number | undefined => {
  const [first] = element;
  if (first?.kind !== 'placeholder') return undefined;
  const cast =
    element.length === 3 && isPunctuation(element[1], '::') && element[2]?.kind === 'name';
  return element.length === 1 || cast ? first.index : undefined;
};

/** `column IN (?, ?)`, `column NOT IN (…)`, `column = ANY(?)`. */
const nameLists = (tokens: Token[], name: Name): void => {
  tokens.forEach((token, open) => {
    if (!isPunctuation(token, '(')) return;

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
    if (column === undefined) return;

    for (const element of listAt(tokens, open)?.elements ?? []) {
      const index = placeholderOf(element);
      if (index !== undefined) name(index, column);
    }
  });
};

/** `INSERT INTO t (a, b) VALUES (?, ?), (?, ?)`: each value by its column's position. */
const nameInsertValues = (tokens: Token[], name: Name): void => {
  const first = tokens[0];
  if (!isKeyword(first, 'INSERT') && !isKeyword(first, 'REPLACE')) return;

  // `INSERT OR IGNORE INTO`, `INSERT IGNORE INTO`, `INSERT LOW_PRIORITY INTO`.
  const into = tokens.findIndex((token, index) => index <= 3 && isKeyword(token, 'INTO'));
  if (into === -1 || tokens[into + 1]?.kind !== 'name' || !isPunctuation(tokens[into + 2], '(')) {
    return;
  }

  const columnList = listAt(tokens, into + 2);
  if (!columnList) return;
  const columns = columnList.elements.map((element) => {
    const [only] = element;
    return element.length === 1 && only?.kind === 'name' ? only.value : undefined;
  });

  let at = columnList.end;
  if (!isKeyword(tokens[at], 'VALUES')) return;
  at += 1;

  while (isPunctuation(tokens[at], '(')) {
    const row = listAt(tokens, at);
    if (!row) return;

    row.elements.forEach((element, position) => {
      const index = placeholderOf(element);
      const column = columns[position];
      if (index !== undefined && column !== undefined) name(index, column);
    });

    at = row.end;
    if (!isPunctuation(tokens[at], ',')) return;
    at += 1;
  }
};
