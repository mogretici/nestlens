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
 * the value and what comes after it, the last occurrence of that, so a value
 * holding a quote or a parenthesis is taken out whole; a message cut before
 * the end of the value loses everything after its start. Names — the key, the
 * column, the type, the table — stay: they are what the line is read for.
 * SQLite and Prisma (`Unique constraint failed on the fields: (`email`)`)
 * quote no value.
 */
interface ValueShape {
  /** What precedes the value, the value starting where it ends. */
  readonly before: RegExp;
  /** What follows it, the last occurrence counting; none means the line's end. */
  readonly after: readonly string[];
}

const SHAPES: readonly ValueShape[] = [
  { before: /Duplicate entry '/, after: ["' for key '"] },
  { before: /Incorrect [A-Za-z ]+ value: '/, after: ["' for column '"] },
  { before: /Truncated incorrect [A-Za-z ]+ value: '/, after: ["'"] },
  { before: /invalid input syntax for type [^:"]+: "/, after: ['"'] },
  { before: /invalid input value for enum [^:"]+: "/, after: ['"'] },
  {
    before: /Key \([^)]*\)=\(/,
    after: [') already exists', ') is not present in table', ') conflicts with existing key'],
  },
];

/**
 * Whether `text` may hold one of the shapes above: what precedes each value,
 * in one test. A text it does not match quotes no value, and a caller with
 * many texts to look at — every log line — can skip it without reading it
 * line by line.
 */
export const mayQuoteErrorValues = (() => {
  const anchors = new RegExp(SHAPES.map(({ before }) => before.source).join('|'));
  return (text: string): boolean => anchors.test(text);
})();

export function redactErrorValues(message: string, replacement: string): string {
  let redacted = message;

  for (const { before, after } of SHAPES) {
    const opening = before.exec(redacted);
    if (!opening) continue;

    const start = opening.index + opening[0].length;
    const ends = after
      .map((suffix) => redacted.lastIndexOf(suffix))
      .filter((index) => index >= start);
    const end = ends.length > 0 ? Math.max(...ends) : redacted.length;

    redacted = `${redacted.slice(0, start)}${replacement}${redacted.slice(end)}`;
  }

  return redacted;
}
