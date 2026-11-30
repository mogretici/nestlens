/**
 * A database's error with the values it quotes taken out.
 *
 * A failed query's entry keeps one line of the driver's message, and the
 * common failures quote the value that caused them:
 *
 * ```text
 * Duplicate entry 'ada@example.com' for key 'users.email'          MySQL, MariaDB
 * Incorrect integer value: 'forty-two' for column 'age' at row 1   MySQL
 * invalid input syntax for type integer: "forty-two"               Postgres
 * Key (email)=(ada@example.com) already exists.                    Postgres's detail
 * Failing row contains (7, null, ada@example.com).                 Postgres's detail
 * ```
 *
 * Where a query's parameters are not recorded, that line was the one place
 * the value still reached storage. Each shape is read by what comes before
 * the value and what comes after it, the last occurrence of that on the line,
 * so a value holding a quote or a parenthesis is taken out whole; one holding
 * a newline is read to where it closes, a few lines below at most. Names —
 * the key, the column, the type, the table — stay: they are what the line is
 * read for. SQLite and Prisma (`Unique constraint failed on the fields:
 * (`email`)`) quote no value. SQL Server's `The duplicate key value is (…)`
 * and Postgres's `value "…" is out of range` and `column "…" does not exist`
 * are read too: the last names a column, and a column named
 * `"ada@example.com"` that does not exist is a value someone double-quoted;
 * one that exists, as a constraint's message names it, stays. MongoDB's
 * `E11000 … dup key: { … }` is read as well, and its field names stay.
 *
 * Most openings are a driver's own words, and a message cut before the end of
 * its value loses everything after the value's start. `value "`, `column "`
 * and `Key (…)=(` are an application's words too — a feature flag's, a
 * migration's, a translation's log line — and are read only where the
 * driver's closing text follows them.
 */
interface ValueShape {
  /** What precedes the value, the value starting where it ends. */
  readonly before: RegExp;
  /** What follows it, the last occurrence on its line counting. */
  readonly after: readonly (string | RegExp)[];
  /**
   * Take the first occurrence of what follows instead: where the line goes on
   * to quote a name the same way, as `column "…" of relation "…"` does.
   */
  readonly nearest?: boolean;
  /**
   * What precedes the value is a driver's alone: with nothing that follows —
   * a message cut short — the value runs to the line's end. Without it, a
   * value is taken out only where what follows it is there.
   */
  readonly unmistakable?: boolean;
  /** The value is a name or a number, on one line: what follows is not looked for below it. */
  readonly oneLine?: boolean;
}

const SHAPES: readonly ValueShape[] = [
  { before: /Duplicate entry '/, after: ["' for key '"], unmistakable: true },
  // MySQL's ER_WRONG_VALUE, `Incorrect DATE value: '…'`, has nothing after it.
  { before: /Incorrect [A-Za-z ]+ value: '/, after: ["' for column '"], unmistakable: true },
  { before: /Truncated incorrect [A-Za-z ]+ value: '/, after: ["'"], unmistakable: true },
  { before: /invalid input syntax for type [^:"]+: "/, after: ['"'], unmistakable: true },
  { before: /invalid input value for enum [^:"]+: "/, after: ['"'], unmistakable: true },
  // SQL Server: `… The duplicate key value is (ada@example.com).`
  { before: /The duplicate key value is \(/, after: [').'], unmistakable: true },
  { before: /value "/, after: ['" is out of range for type'], oneLine: true },
  // A name, quoted as one — and what was meant as a value when it was written
  // in double quotes: `WHERE email = "ada@example.com"` on Postgres.
  // Only where the column does not exist: `null value in column "name" of
  // relation "users"` names a column that does, and keeps it.
  {
    before: /column "/,
    after: ['" does not exist', /" of relation "[^"]*" does not exist/],
    nearest: true,
    oneLine: true,
  },
  {
    before: /Key \([^)]*\)=\(/,
    after: [
      ') already exists',
      ') is not present in table',
      ') is still referenced from table',
      ') conflicts with existing key',
    ],
  },
  // An exclusion constraint's detail names the key it clashed with as well.
  { before: /conflicts with existing key \([^)]*\)=\(/, after: [').'], unmistakable: true },
  // A NOT NULL or CHECK violation's detail: `Failing row contains (7, null, ada@example.com).`
  { before: /Failing row contains \(/, after: [').'], unmistakable: true },
];

/** How far below its opening a value's closing text is looked for: lines, and characters of value. */
const MAX_VALUE_LINES = 4;
const MAX_VALUE_LENGTH = 1000;

const DUP_KEY = 'dup key: {';

/**
 * Whether `text` may hold anything `redactErrorValues` takes out: what
 * precedes each shape's value, and MongoDB's `dup key: {`, in one test. A
 * text it does not match quotes no value, and a caller with many texts to
 * look at — every log line — can skip it without reading it line by line.
 * Built from the shapes themselves, so it covers every one there is.
 */
export const mayQuoteErrorValues = (() => {
  const escape = (literal: string): string => literal.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
  const anchors = new RegExp(
    [...SHAPES.map(({ before }) => before.source), escape(DUP_KEY)].join('|'),
  );
  return (text: string): boolean => anchors.test(text);
})();

/**
 * MongoDB's `dup key: { email: "ada@example.com", tenant: 7 }`, each field
 * kept and each value replaced: a string (a comma or a brace inside it
 * included), a number, an `ObjectId('…')`, a nested document. Read to the end
 * of the line when it is cut before the document closes.
 */
const redactDuplicateKey = (message: string, replacement: string): string => {
  const at = message.indexOf(DUP_KEY);
  if (at === -1) return message;

  let out = message.slice(0, at + DUP_KEY.length);
  let i = at + DUP_KEY.length;
  let depth = 0;
  let quote: string | undefined;
  let inValue = false;

  for (; i < message.length; i += 1) {
    const char = message.charAt(i);
    if (quote) {
      if (char === '\\') i += 1;
      else if (char === quote) quote = undefined;
      continue;
    }
    if (inValue) {
      if (char === '"' || char === "'") quote = char;
      else if (char === '{' || char === '(' || char === '[') depth += 1;
      else if ((char === '}' || char === ')' || char === ']') && depth > 0) depth -= 1;
      else if (depth === 0 && (char === ',' || char === '}')) {
        const spaced = char === '}' && message.charAt(i - 1) === ' ' ? ' ' : '';
        out += `${replacement}${spaced}${char}`;
        inValue = false;
        if (char === '}') return out + message.slice(i + 1);
      }
      continue;
    }
    out += char;
    if (char === ':') {
      inValue = true;
      // The space after the colon stays where it was.
      while (message.charAt(i + 1) === ' ') {
        out += ' ';
        i += 1;
      }
    } else if (char === '}') {
      return out + message.slice(i + 1);
    }
  }

  return inValue ? `${out}${replacement}` : out;
};

/** Where in `line`, from `start` on, the first or the last occurrence of `suffix` begins; -1 for none. */
const occurrence = (
  line: string,
  start: number,
  suffix: string | RegExp,
  first: boolean,
): number => {
  if (typeof suffix === 'string') {
    return first ? line.indexOf(suffix, start) : line.lastIndexOf(suffix);
  }
  const found = [...line.slice(start).matchAll(new RegExp(suffix.source, 'g'))];
  const match = first ? found[0] : found[found.length - 1];
  return match ? start + match.index : -1;
};

/** Where in `line`, from `start` on, what follows a shape's value begins. */
const closingIn = (
  line: string,
  start: number,
  { after, nearest }: ValueShape,
): number | undefined => {
  const ends = after
    .map((suffix) => occurrence(line, start, suffix, nearest === true))
    .filter((index) => index >= start);
  if (ends.length === 0) return undefined;
  return nearest ? Math.min(...ends) : Math.max(...ends);
};

/**
 * The first line below `opened`, within the bound, holding what follows a
 * value of which `length` characters are on the line it opened on.
 */
const closingBelow = (
  lines: readonly string[],
  opened: number,
  length: number,
  shape: ValueShape,
): { line: number; end: number } | undefined => {
  let spanned = length;
  const last = Math.min(lines.length - 1, opened + MAX_VALUE_LINES);
  for (let line = opened + 1; line <= last; line += 1) {
    const end = closingIn(lines[line], 0, shape);
    // The newline before this line is part of the value.
    if (end !== undefined) return spanned + 1 + end <= MAX_VALUE_LENGTH ? { line, end } : undefined;
    spanned += 1 + lines[line].length;
    if (spanned > MAX_VALUE_LENGTH) return undefined;
  }
  return undefined;
};

/**
 * `text` with the values the driver errors in it quote replaced: each line on
 * its own, but for a value that closes on a line below the one it opened on,
 * which is replaced up to there, the lines it held with it.
 */
export function redactErrorValues(text: string, replacement: string): string {
  const lines = text.split('\n');
  const result: string[] = [];

  for (let index = 0; index < lines.length; index += 1) {
    let line = redactDuplicateKey(lines[index], replacement);

    for (const shape of SHAPES) {
      const opening = shape.before.exec(line);
      if (!opening) continue;

      const start = opening.index + opening[0].length;
      const end = closingIn(line, start, shape);
      if (end !== undefined) {
        line = `${line.slice(0, start)}${replacement}${line.slice(end)}`;
        continue;
      }

      const below = shape.oneLine
        ? undefined
        : closingBelow(lines, index, line.length - start, shape);
      if (below) {
        line = `${line.slice(0, start)}${replacement}${lines[below.line].slice(below.end)}`;
        index = below.line;
      } else if (shape.unmistakable) {
        line = `${line.slice(0, start)}${replacement}`;
      }
    }

    result.push(line);
  }

  return result.join('\n');
}
