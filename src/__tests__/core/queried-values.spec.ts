/**
 * Which fields of which entries lose the values a failed query's error
 * quotes, and what of them stays. The driver texts are those measured against
 * MySQL 8.4 (mysql2) and Postgres 14 and 17 (pg) in query-values-real.spec.ts;
 * the `util.inspect` lines are what Nest 11's ExceptionsHandler logs for a
 * mysql2 and a pg error.
 */
import { describe, it, expect } from 'vitest';
import { withoutQueriedValues } from '../../core/queried-values';
import { ORDINARY_LINES } from '../support/ordinary-lines';

const R = '***REDACTED***';
const DUPLICATE = "Duplicate entry 'ada@example.com' for key 'nl_err_users.email'";
const UNQUOTED_DUPLICATE = `Duplicate entry '${R}' for key 'nl_err_users.email'`;
const STACK = `QueryFailedError: ${DUPLICATE}\n    at Query.onResult (node_modules/mysql2/lib/commands/query.js:90:20)`;

describe('withoutQueriedValues', () => {
  it("takes the value out of an exception's message, stack and cause", () => {
    const payload = withoutQueriedValues(
      'exception',
      {
        name: 'QueryFailedError',
        message: DUPLICATE,
        stack: STACK,
        cause: { name: 'QueryFailedError', message: DUPLICATE, stack: STACK },
      },
      R,
    );

    expect(payload.message).toBe(UNQUOTED_DUPLICATE);
    expect(payload.stack).toBe(
      `QueryFailedError: ${UNQUOTED_DUPLICATE}\n    at Query.onResult (node_modules/mysql2/lib/commands/query.js:90:20)`,
    );
    expect(payload.cause).toMatchObject({ message: UNQUOTED_DUPLICATE });
  });

  it('takes the statement’s literals and the detail’s value out of an inspected error', () => {
    const inspected = [
      `Error: ${DUPLICATE}`,
      '    at Query.onResult (node_modules/mysql2/lib/commands/query.js:90:20) {',
      "  code: 'ER_DUP_ENTRY',",
      `  sqlMessage: "${DUPLICATE}",`,
      `  sql: "INSERT INTO nl_err_users (email, age) VALUES ('ada@example.com', 42)"`,
      '}',
      "  detail: 'Key (email)=(ada@example.com) already exists.',",
    ].join('\n');

    const { message } = withoutQueriedValues('log', { level: 'error', message: inspected }, R);

    expect(message).not.toContain('ada@example.com');
    expect(message).toContain('sql: "INSERT INTO nl_err_users (email, age) VALUES (?, ?)"');
    expect(message).toContain(`detail: 'Key (email)=(${R}) already exists.',`);
    expect(message).toContain("code: 'ER_DUP_ENTRY',");
  });

  it("takes it out of a failed request's recorded error", () => {
    const payload = withoutQueriedValues(
      'request',
      {
        statusCode: 500,
        failed: true,
        responseBody: { error: DUPLICATE, name: 'QueryFailedError' },
      },
      R,
    );

    expect(payload.responseBody).toEqual({ error: UNQUOTED_DUPLICATE, name: 'QueryFailedError' });
  });

  it("takes it out of an operation's errors", () => {
    const payload = withoutQueriedValues(
      'graphql',
      {
        errors: [{ message: 'invalid input syntax for type integer: "forty-two"', path: ['age'] }],
      },
      R,
    );

    expect(payload.errors).toEqual([
      { message: `invalid input syntax for type integer: "${R}"`, path: ['age'] },
    ]);
  });

  it("takes it out of a job's error", () => {
    expect(withoutQueriedValues('job', { status: 'failed', error: DUPLICATE }, R).error).toBe(
      UNQUOTED_DUPLICATE,
    );
  });

  it("replaces the call a Prisma message prints, in a message and a stack's first lines", () => {
    const message = [
      '',
      'Invalid `prisma.user.create()` invocation in',
      '/app/src/users.service.ts:12:27',
      '',
      '→ 12 await prisma.user.create({ data: { email: "alice@example.com", password: "hunter2" } })',
      '',
      'Unique constraint failed on the fields: (`email`)',
    ].join('\n');
    const frame =
      '    at Rn.handleRequestError (node_modules/@prisma/client/runtime/library.js:121:7315)';
    const payload = withoutQueriedValues(
      'exception',
      {
        name: 'PrismaClientKnownRequestError',
        message,
        stack: `PrismaClientKnownRequestError: ${message}\n${frame}`,
      },
      R,
    );

    expect(payload.message).toBe(
      [
        '',
        'Invalid `prisma.user.create()` invocation in',
        R,
        'Unique constraint failed on the fields: (`email`)',
      ].join('\n'),
    );
    expect(payload.stack).not.toContain('hunter2');
    expect(payload.stack).toContain(
      `Unique constraint failed on the fields: (\`email\`)\n${frame}`,
    );
  });

  // Every text is tested once, whole, before it is read line by line; a shape
  // that test missed would be let through untouched.
  it.each([
    "Duplicate entry 'ada@example.com' for key 'users.email'",
    "Incorrect integer value: 'forty-two' for column 'age' at row 1",
    "Truncated incorrect DOUBLE value: 'abc-secret'",
    'invalid input syntax for type integer: "forty-two"',
    'invalid input value for enum nl_role: "superuser"',
    'Key (email)=(ada@example.com) already exists.',
    `  sql: "SELECT * FROM users WHERE email = 'ada@example.com'"`,
    "Cannot insert duplicate key in object 'dbo.users'. The duplicate key value is (ada@example.com).",
    'value "forty-two" is out of range for type integer',
    'column "ada@example.com" does not exist',
    'E11000 duplicate key error collection: db.users index: email_1 dup key: { email: "ada@example.com" }',
  ])('lets no shape past the test every line is given first: %s', (line) => {
    const message = `Error: the query failed\n    at Query.run (query.js:1:1)\n${line}`;
    const { message: kept } = withoutQueriedValues('log', { level: 'error', message }, R);

    expect(kept).not.toBe(message);
    expect(kept).not.toMatch(/ada@example\.com|forty-two|abc-secret|superuser/);
  });

  it.each(ORDINARY_LINES)('hands back an ordinary line as it was, in every field: %s', (line) => {
    const stack = `Error: ${line}\n    at Flags.load (flags.service.ts:12:3)`;
    const payloads: [Parameters<typeof withoutQueriedValues>[0], Record<string, unknown>][] = [
      ['log', { level: 'log', message: line }],
      ['exception', { name: 'Error', message: line, stack, cause: { message: line, stack } }],
      ['request', { statusCode: 500, responseBody: { error: line, name: 'Error' } }],
      ['graphql', { errors: [{ message: line, path: ['flags'] }] }],
      ['job', { status: 'failed', error: line }],
    ];

    for (const [type, payload] of payloads) {
      expect(withoutQueriedValues(type, payload, R)).toBe(payload);
    }
  });

  describe('a quoted value holding a newline', () => {
    const MULTILINE = "Duplicate entry 'line1\nada-second@example.com' for key 'users.email'";
    const UNQUOTED = `Duplicate entry '${R}' for key 'users.email'`;
    const FRAME = '    at Query.onResult (node_modules/mysql2/lib/commands/query.js:90:20)';

    it("keeps none of it in an exception's message and stack", () => {
      const payload = withoutQueriedValues(
        'exception',
        {
          name: 'QueryFailedError',
          message: MULTILINE,
          stack: `QueryFailedError: ${MULTILINE}\n${FRAME}`,
        },
        R,
      );

      expect(payload.message).toBe(UNQUOTED);
      expect(payload.stack).toBe(`QueryFailedError: ${UNQUOTED}\n${FRAME}`);
    });

    it('keeps none of it in an error log line', () => {
      const message = [`Error: ${MULTILINE}`, `${FRAME} {`, "  code: 'ER_DUP_ENTRY',", '}'].join(
        '\n',
      );

      expect(withoutQueriedValues('log', { level: 'error', message }, R).message).toBe(
        [`Error: ${UNQUOTED}`, `${FRAME} {`, "  code: 'ER_DUP_ENTRY',", '}'].join('\n'),
      );
    });

    it("keeps none of it in a failed request's recorded error", () => {
      const payload = withoutQueriedValues(
        'request',
        { statusCode: 500, responseBody: { error: MULTILINE, name: 'QueryFailedError' } },
        R,
      );

      expect(payload.responseBody).toEqual({ error: UNQUOTED, name: 'QueryFailedError' });
    });
  });

  it('leaves what is the application’s data to the masker', () => {
    const payload = { level: 'error', message: 'saved', metadata: { note: DUPLICATE } };

    expect(withoutQueriedValues('log', payload, R)).toBe(payload);
  });

  it('hands back the same payload when nothing quotes a value', () => {
    const payload = { name: 'TypeError', message: 'x is undefined', stack: 'TypeError: x' };

    expect(withoutQueriedValues('exception', payload, R)).toBe(payload);
  });
});
