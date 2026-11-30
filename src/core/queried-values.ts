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
 * operation's errors, a job's or a schedule's `error` — and each kept
 * `Duplicate entry 'ada@example.com' for key …` whole. Read line by line, so
 * a stack's first line loses its value and its frames are left as they are;
 * a value holding a newline is taken out to the line it closes on.
 *
 * Nest's ExceptionsHandler logs an error as `util.inspect` prints it, with the
 * driver's own fields after the stack — mysql2's `sqlMessage` and its `sql`,
 * pg's `detail` — so a line holding a quoted `sql:` has the statement's
 * literals taken out as the query watcher takes them out of a statement.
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

/** `  sql: "INSERT … VALUES ('ada@example.com')",` as `util.inspect` prints a driver's field. */
const INSPECTED_SQL = /^(\s*sql: )(["'`])(.*)\2(,?)$/;

const withoutSqlLiterals = (line: string): string => {
  const sql = INSPECTED_SQL.exec(line);
  if (!sql) return line;
  const [, label, quote, statement, comma] = sql;
  return `${label}${quote}${removeSqlLiterals(statement).text}${quote}${comma}`;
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

/** What an inspected `sql:` line and a Prisma header start with, tested on the whole text. */
const OTHER_ANCHORS = /sql: |Invalid `/;

/**
 * Whether `text` can hold anything taken out here. Most texts — every info
 * line a busy application logs — hold none, and are let through on one test
 * of the whole text rather than split and read line by line.
 */
const mayQuoteValues = (text: string): boolean =>
  OTHER_ANCHORS.test(text) || mayQuoteErrorValues(text);

const lineByLine = (text: string, replacement: string): string =>
  !mayQuoteValues(text)
    ? text
    : redactErrorValues(
        withoutPrismaCalls(text.split('\n'), replacement).map(withoutSqlLiterals).join('\n'),
        replacement,
      );

/**
 * `holder` with each named string field redacted; the same object, and
 * nothing allocated, when nothing changed — the case of almost every entry.
 */
const redactFields = (holder: Payload, keys: readonly string[], replacement: string): Payload => {
  let result = holder;
  for (const key of keys) {
    const value = holder[key];
    if (typeof value !== 'string') continue;
    const redacted = lineByLine(value, replacement);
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
          isPayload(error) ? redactFields(error, MESSAGE, replacement) : error,
        );
        if (errors.some((error, index) => error !== (result.errors as unknown[])[index])) {
          result = { ...result, errors };
        }
      }
      break;
    default:
      break;
  }

  return result;
}
