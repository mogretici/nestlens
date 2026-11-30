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
 * ```
 *
 * Where a query's parameters are not recorded, that line was the one place
 * the value still reached storage. Each shape is read by what comes before
 * the value and what comes after it, the last occurrence of that on the line,
 * so a value holding a quote or a parenthesis is taken out whole. Names —
 * the key, the column, the type, the table — stay: they are what the line is
 * read for. SQLite and Prisma (`Unique constraint failed on the fields:
 * (`email`)`) quote no value. SQL Server's `The duplicate key value is (…)`
 * and Postgres's `value "…" is out of range` and `column "…" does not exist`
 * are read too: the last names a column, and a column named
 * `"ada@example.com"` is a value someone double-quoted. So is MongoDB's
 * `E11000 … dup key: { … }`, whose field names stay.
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
  readonly after: readonly string[];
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
  { before: /value "/, after: ['" is out of range for type'] },
  // A name, quoted as one — and what was meant as a value when it was written
  // in double quotes: `WHERE email = "ada@example.com"` on Postgres.
  { before: /column "/, after: ['" of relation', '" does not exist'], nearest: true },
  {
    before: /Key \([^)]*\)=\(/,
    after: [') already exists', ') is not present in table', ') conflicts with existing key'],
  },
];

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

/** Where in `line`, from `start` on, what follows a shape's value begins. */
const closingIn = (
  line: string,
  start: number,
  { after, nearest }: ValueShape,
): number | undefined => {
  const ends = after
    .map((suffix) => (nearest ? line.indexOf(suffix, start) : line.lastIndexOf(suffix)))
    .filter((index) => index >= start);
  if (ends.length === 0) return undefined;
  return nearest ? Math.min(...ends) : Math.max(...ends);
};

export function redactErrorValues(message: string, replacement: string): string {
  let redacted = redactDuplicateKey(message, replacement);

  for (const shape of SHAPES) {
    const opening = shape.before.exec(redacted);
    if (!opening) continue;

    const start = opening.index + opening[0].length;
    const end =
      closingIn(redacted, start, shape) ?? (shape.unmistakable ? redacted.length : undefined);
    if (end === undefined) continue;

    redacted = `${redacted.slice(0, start)}${replacement}${redacted.slice(end)}`;
  }

  return redacted;
}
