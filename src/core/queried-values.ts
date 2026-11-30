import { EntryType } from '../types';
import { mayQuoteErrorValues, redactErrorValues } from '../watchers/query/error-values';
import { removeSqlLiterals } from '../watchers/query/sql-literals';

/**
 * A payload with the values a failed query's error quotes taken out of every
 * field that carries such an error, where query parameters are not recorded.
 *
 * The query watcher takes them out of the query's own entry. The same driver
 * message reaches every entry the failure touches — the exception the request
 * ended in, its stack and its cause's, the failed request's
 * `responseBody.error`, the line Nest's ExceptionsHandler logs, a GraphQL
 * operation's errors and their extensions, a batch's errors, a job's or a
 * schedule's `error` — and each kept
 * `Duplicate entry 'ada@example.com' for key …` whole. Read line by line, so
 * a stack's first line loses its value and its frames are left as they are;
 * a value holding a newline is taken out to the line it closes on.
 *
 * Nest's ExceptionsHandler logs an error as `util.inspect` prints it, with its
 * own fields after the stack — TypeORM's `query` and `parameters`, mysql2's
 * `sqlMessage` and `sql`, pg's `detail`, `where` and `internalQuery` — and a
 * thrown object is recorded as its JSON. A statement field has its literals
 * taken out as the query watcher takes them out of a statement, and a field
 * of bound values is replaced whole, in either form.
 *
 * A Prisma message prints the call it refused — its argument values among it
 * — between its `Invalid \`prisma.user.create()\` invocation` header and the
 * line that says what failed. The query watcher keeps that last line; here
 * the call is replaced, and the header and that line stay, in a message and
 * in the first lines of a stack.
 *
 * Only these fields: a value that is the application's data — a body, a
 * log's metadata — is the masker's to judge by its name.
 */
type Payload = Record<string, unknown>;

/**
 * The fields an ORM or a driver keeps a failed statement in — TypeORM's
 * `query`, mysql2's and Sequelize's `sql`, pg's `internalQuery` and `where`
 * (`unnamed portal parameter $1 = '…'`) — and the values it was bound with:
 * TypeORM's `parameters`, Knex's `bindings`.
 */
const STATEMENT_FIELDS: readonly string[] = ['sql', 'query', 'internalQuery', 'where'];
const BOUND_FIELDS: readonly string[] = ['parameters', 'bindings'];

/**
 * One of those fields as `util.inspect` prints an error's — one to a line,
 * `  query: '…',` — or an object's on one line, `{ query: '…', parameters:
 * [ … ] }`, and as JSON renders it, `{"query":"…"}`: at the line's start or
 * after `{` or `,`, so a sentence's `where:` is not one.
 */
const FIELD = new RegExp(
  `(?:^\\s*|[{,]\\s*)("?)(${[...STATEMENT_FIELDS, ...BOUND_FIELDS].join('|')})\\1:\\s*`,
  'g',
);
const MAY_HOLD_FIELD = new RegExp(
  `(?:^|[\\s{,])"?(?:${[...STATEMENT_FIELDS, ...BOUND_FIELDS].join('|')})"?:`,
);

/**
 * What says a text is a database's error, and its fields a driver's rather
 * than an application's own `query` or `where`: TypeORM's `QueryFailedError`
 * and its `driverError`, mysql2's `sqlMessage`, `sqlState` and `errno`, an
 * error code — mysql2's `ER_…` or a five-character SQLSTATE such as pg's
 * `23505` — or Prisma's invocation header. A driver message one of the
 * shapes takes a value out of says so too. Without any, a search term logged
 * as `{ query: "red shoes size 42" }` is the application's data, left to
 * masking by name.
 */
const DRIVER_ERROR = new RegExp(
  [
    'QueryFailedError',
    'driverError',
    'sqlMessage',
    'sqlState',
    '\\berrno"?\\s*:',
    '\\bcode"?\\s*:\\s*["\'`](?:ER_[A-Z0-9_]+|[0-9A-Z]{5})["\'`]',
    'Invalid `[^`]+` invocation',
  ].join('|'),
);

const QUOTES = new Set(["'", '"', '`']);

/** Where the value starting at `start` ends: after its closing quote or bracket, or the line's end. */
const valueEnd = (line: string, start: number): { end: number; closed: boolean } => {
  const open = line.charAt(start);
  let depth = 0;
  let quote: string | undefined;
  for (let i = start; i < line.length; i += 1) {
    const char = line.charAt(i);
    if (quote) {
      if (char === '\\') i += 1;
      else if (char === quote) {
        quote = undefined;
        if (open !== '[') return { end: i + 1, closed: true };
      }
    } else if (QUOTES.has(char)) quote = char;
    else if (char === '[') depth += 1;
    else if (char === ']' && --depth === 0) return { end: i + 1, closed: true };
  }
  return { end: line.length, closed: false };
};

/**
 * `line` with each statement field's literals replaced, as the query watcher
 * replaces a statement's, and each bound field's value replaced whole. A
 * string `util.inspect` cut at its length limit — `'INSERT …'... 64 more
 * characters` — is read to the quote that ends what was kept.
 */
const withoutStatementFields = (line: string, replacement: string): string => {
  let result = '';
  let from = 0;
  FIELD.lastIndex = 0;
  for (let match = FIELD.exec(line); match; match = FIELD.exec(line)) {
    const start = match.index + match[0].length;
    const open = line.charAt(start);
    const statement = STATEMENT_FIELDS.includes(match[2]);
    if (statement ? !QUOTES.has(open) : !QUOTES.has(open) && open !== '[') continue;

    const { end, closed } = valueEnd(line, start);
    const value = statement
      ? `${open}${removeSqlLiterals(line.slice(start + 1, closed ? end - 1 : end)).text}${closed ? open : ''}`
      : match[1]
        ? JSON.stringify(replacement)
        : replacement;
    result += `${line.slice(from, start)}${value}`;
    from = end;
    FIELD.lastIndex = end;
  }
  return from === 0 ? line : `${result}${line.slice(from)}`;
};

/** Prisma's header: ``Invalid `prisma.user.create()` invocation:``, or `… invocation in`. */
const PRISMA_INVOCATION = /^\s*Invalid `[^`]+` invocation\b/;
/** A stack frame, where a stack's message ends. */
const FRAME = /^\s+at /;

/** `lines` with the call between each Prisma header and the line that says what failed replaced. */
const withoutPrismaCalls = (lines: readonly string[], replacement: string): string[] => {
  const result: string[] = [];
  for (let index = 0; index < lines.length; index += 1) {
    result.push(lines[index]);
    if (!PRISMA_INVOCATION.test(lines[index])) continue;

    let end = index + 1;
    while (end < lines.length && !FRAME.test(lines[end])) end += 1;
    let last = end - 1;
    while (last > index && lines[last].trim() === '') last -= 1;
    // Nothing between the header and the line that says what failed.
    if (last <= index + 1) continue;

    result.push(replacement, lines[last]);
    index = last;
  }
  return result;
};

/** What a Prisma header starts with, tested on the whole text. */
const PRISMA_ANCHOR = /Invalid `/;

/**
 * Whether `text` can hold anything taken out here. Most texts — every info
 * line a busy application logs — hold none, and are let through on one test
 * of the whole text rather than split and read line by line.
 */
const mayQuoteValues = (text: string): boolean =>
  PRISMA_ANCHOR.test(text) || MAY_HOLD_FIELD.test(text) || mayQuoteErrorValues(text);

/**
 * `text` with every value a failed query's error, statement or parameters
 * put in it taken out, as the collector takes them out of an entry's fields.
 * Also what a thrown object's rendering is read with, before it is cut.
 */
export const withoutQueriedText = (text: string, replacement: string): string => {
  if (!mayQuoteValues(text)) return text;

  const withoutCalls = withoutPrismaCalls(text.split('\n'), replacement).join('\n');
  const unquoted = redactErrorValues(withoutCalls, replacement);
  if (unquoted === withoutCalls && !DRIVER_ERROR.test(withoutCalls)) return unquoted;

  return unquoted
    .split('\n')
    .map((line) => withoutStatementFields(line, replacement))
    .join('\n');
};

/**
 * `holder` with each named string field redacted; the same object, and
 * nothing allocated, when nothing changed — the case of almost every entry.
 */
const redactFields = (holder: Payload, keys: readonly string[], replacement: string): Payload => {
  let result = holder;
  for (const key of keys) {
    const value = holder[key];
    if (typeof value !== 'string') continue;
    const redacted = withoutQueriedText(value, replacement);
    if (redacted === value) continue;
    if (result === holder) result = { ...holder };
    result[key] = redacted;
  }
  return result;
};

const ERROR: readonly string[] = ['error'];
const MESSAGE: readonly string[] = ['message'];
const MESSAGE_AND_STACK: readonly string[] = ['message', 'stack'];

const isPayload = (value: unknown): value is Payload =>
  typeof value === 'object' && value !== null && !Array.isArray(value);

/** How deep a GraphQL error's `extensions` are read: Apollo's `stacktrace` is one level down. */
const MAX_EXTENSIONS_DEPTH = 4;

/**
 * `value` with every string in it read as `withoutQueriedText` reads one;
 * the same value when nothing changed. For a GraphQL error's `extensions`,
 * where Apollo keeps the resolver's `stacktrace` — its first line the
 * driver's message — outside production, and a server's `formatError` an
 * `originalError`.
 */
const withoutQueriedStrings = (value: unknown, replacement: string, depth = 0): unknown => {
  if (typeof value === 'string') return withoutQueriedText(value, replacement);
  if (depth >= MAX_EXTENSIONS_DEPTH) return value;
  if (Array.isArray(value)) {
    const items = value.map((item) => withoutQueriedStrings(item, replacement, depth + 1));
    return items.some((item, index) => item !== value[index]) ? items : value;
  }
  if (!isPayload(value)) return value;

  let result = value;
  for (const [key, entry] of Object.entries(value)) {
    const read = withoutQueriedStrings(entry, replacement, depth + 1);
    if (read === entry) continue;
    if (result === value) result = { ...value };
    result[key] = read;
  }
  return result;
};

/** A GraphQL error with its message and its extensions read. */
const withoutQueriedError = (error: unknown, replacement: string): unknown => {
  if (!isPayload(error)) return error;
  const read = redactFields(error, MESSAGE, replacement);
  if (error.extensions === undefined) return read;
  const extensions = withoutQueriedStrings(error.extensions, replacement);
  return extensions === error.extensions ? read : { ...read, extensions };
};

export function withoutQueriedValues(
  type: EntryType,
  payload: Payload,
  replacement: string,
): Payload {
  // Every type that records a failure as a line of text names it `error`.
  let result = redactFields(payload, ERROR, replacement);

  switch (type) {
    case 'exception':
    case 'log':
      result = redactFields(result, MESSAGE_AND_STACK, replacement);
      if (isPayload(result.cause)) {
        const cause = redactFields(result.cause, MESSAGE_AND_STACK, replacement);
        if (cause !== result.cause) result = { ...result, cause };
      }
      break;
    case 'request':
      // A request a handler threw in records the error as `{ error, name }`.
      if (isPayload(result.responseBody)) {
        const body = redactFields(result.responseBody, ERROR, replacement);
        if (body !== result.responseBody) result = { ...result, responseBody: body };
      }
      break;
    case 'graphql':
      if (Array.isArray(result.errors)) {
        const errors = result.errors.map((error: unknown) =>
          withoutQueriedError(error, replacement),
        );
        if (errors.some((error, index) => error !== (result.errors as unknown[])[index])) {
          result = { ...result, errors };
        }
      }
      break;
    case 'batch':
      // A batch records each item's failure as a line of its own.
      if (Array.isArray(result.errors)) {
        const errors = withoutQueriedStrings(result.errors, replacement);
        if (errors !== result.errors) result = { ...result, errors };
      }
      break;
    default:
      break;
  }

  return result;
}
