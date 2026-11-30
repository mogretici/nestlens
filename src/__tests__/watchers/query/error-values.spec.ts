/**
 * A failed query's error, with the value the database quoted taken out.
 *
 * Where parameters are not recorded, the value a statement failed on still
 * reached storage inside the driver's message: MySQL's `Duplicate entry
 * 'ada@example.com' for key …`, Postgres's `invalid input syntax for type
 * integer: "…"`. The texts below are what pg 8 against Postgres 14 and 17, and
 * mysql2 3 against MySQL 8.4, answered (measured 30 Nov 2026); the names stay,
 * the values go.
 */
import { describe, it, expect } from 'vitest';
import { mayQuoteErrorValues, redactErrorValues } from '../../../watchers/query/error-values';
import { ORDINARY_LINES } from '../../support/ordinary-lines';

const R = '***REDACTED***';

/** Every driver shape, as `[name, message, what it is redacted to]`. */
const SHAPE_CASES: [string, string, string][] = [
  [
    'a MySQL duplicate',
    "Duplicate entry 'ada@example.com' for key 'nl_err_users.email'",
    `Duplicate entry '${R}' for key 'nl_err_users.email'`,
  ],
  [
    'a MySQL duplicate whose value holds a quote',
    "Duplicate entry 'o'brien@x' for key 'nl_err_users.email'",
    `Duplicate entry '${R}' for key 'nl_err_users.email'`,
  ],
  [
    'a MySQL duplicate of a composite key',
    "Duplicate entry '7-ada@example.com' for key 'members.PRIMARY'",
    `Duplicate entry '${R}' for key 'members.PRIMARY'`,
  ],
  [
    'a MySQL value of the wrong type',
    "Incorrect integer value: 'forty-two' for column 'age' at row 1",
    `Incorrect integer value: '${R}' for column 'age' at row 1`,
  ],
  [
    'a MySQL date',
    "Incorrect date value: 'not-a-date-secret' for column 'born' at row 1",
    `Incorrect date value: '${R}' for column 'born' at row 1`,
  ],
  [
    'a MySQL value of the wrong kind, which says nothing after it (ER_WRONG_VALUE)',
    "Incorrect DATE value: '2026-13-01-secret'",
    `Incorrect DATE value: '${R}`,
  ],
  [
    'a MySQL truncated value',
    "Truncated incorrect DOUBLE value: 'abc-secret'",
    `Truncated incorrect DOUBLE value: '${R}'`,
  ],
  [
    'a Postgres value of the wrong type',
    'invalid input syntax for type integer: "forty-two"',
    `invalid input syntax for type integer: "${R}"`,
  ],
  [
    'a Postgres uuid',
    'invalid input syntax for type uuid: "not-a-uuid-secret"',
    `invalid input syntax for type uuid: "${R}"`,
  ],
  [
    'a Postgres enum',
    'invalid input value for enum nl_role: "superuser"',
    `invalid input value for enum nl_role: "${R}"`,
  ],
  [
    'a Postgres key, as a detail line quotes it',
    'Key (email)=(ada@example.com) already exists.',
    `Key (email)=(${R}) already exists.`,
  ],
  [
    'a Postgres foreign key',
    'Key (user_id)=(99) is not present in table "nl_err_users".',
    `Key (user_id)=(${R}) is not present in table "nl_err_users".`,
  ],
  [
    'a Postgres composite key whose value holds a parenthesis',
    'Key (tenant, email)=(7, a(b)@x) already exists.',
    `Key (tenant, email)=(${R}) already exists.`,
  ],
  [
    'a Postgres row a NOT NULL or CHECK constraint refused, as its detail quotes it',
    'Failing row contains (7, null, ada@example.com).',
    `Failing row contains (${R}).`,
  ],
  [
    'a Postgres key a row still refers to',
    'Key (id)=(ada@example.com) is still referenced from table "orders".',
    `Key (id)=(${R}) is still referenced from table "orders".`,
  ],
  [
    'a Postgres exclusion, with both keys',
    'Key (room, during)=(7, [2026-01-01,2026-01-02)) conflicts with existing key (room, during)=(7, [2026-01-01,2026-01-03)).',
    `Key (room, during)=(${R}) conflicts with existing key (room, during)=(${R}).`,
  ],
  [
    'a SQL Server duplicate',
    "Violation of UNIQUE KEY constraint 'UQ_users_email'. Cannot insert duplicate key in object 'dbo.users'. The duplicate key value is (ada@example.com).",
    `Violation of UNIQUE KEY constraint 'UQ_users_email'. Cannot insert duplicate key in object 'dbo.users'. The duplicate key value is (${R}).`,
  ],
  [
    'a Postgres number out of range',
    'value "99999999999" is out of range for type integer',
    `value "${R}" is out of range for type integer`,
  ],
  [
    'a Postgres column that does not exist, which can be a mistyped value',
    'column "ada@example.com" does not exist',
    `column "${R}" does not exist`,
  ],
  [
    'a Postgres column of a relation that does not exist',
    'column "ada@example.com" of relation "users" does not exist',
    `column "${R}" of relation "users" does not exist`,
  ],
];

/** MongoDB's duplicate key, as `[name, message, what it is redacted to]`. */
const MONGO_CASES: [string, string, string][] = [
  [
    'one field',
    'E11000 duplicate key error collection: db.users index: email_1 dup key: { email: "ada@example.com" }',
    `E11000 duplicate key error collection: db.users index: email_1 dup key: { email: ${R} }`,
  ],
  [
    'a compound key, with a number and a string holding a comma and a brace',
    'E11000 duplicate key error collection: db.members index: tenant_1_name_1 dup key: { tenant: 7, name: "Lovelace, Ada }" }',
    `E11000 duplicate key error collection: db.members index: tenant_1_name_1 dup key: { tenant: ${R}, name: ${R} }`,
  ],
  [
    'an ObjectId',
    "E11000 duplicate key error collection: db.users index: _id_ dup key: { _id: ObjectId('65a1b2c3d4e5f60718293a4b') }",
    `E11000 duplicate key error collection: db.users index: _id_ dup key: { _id: ${R} }`,
  ],
  [
    'a nested document and a dotted path',
    'E11000 duplicate key error collection: db.users index: profile.handle_1 dup key: { profile.handle: "ada", meta: { a: 1, b: "x" } }',
    `E11000 duplicate key error collection: db.users index: profile.handle_1 dup key: { profile.handle: ${R}, meta: ${R} }`,
  ],
  [
    'a key cut off by the line limit',
    'E11000 duplicate key error collection: db.users index: email_1 dup key: { email: "ada@exa',
    `E11000 duplicate key error collection: db.users index: email_1 dup key: { email: ${R}`,
  ],
];

describe('redactErrorValues', () => {
  it.each(SHAPE_CASES)('takes the value out of %s', (_name, message, expected) => {
    expect(redactErrorValues(message, R)).toBe(expected);
  });

  /**
   * The broad openings — `value "`, `column "`, `Key (…)=(` — are written by
   * applications too, and are read as a driver's only with the text the
   * driver closes them with.
   */
  it.each(ORDINARY_LINES)('leaves an ordinary line as it was: %s', (line) => {
    expect(redactErrorValues(line, R)).toBe(line);
  });

  /**
   * A value holding a newline puts the text that closes it on a later line:
   * read line by line, its second line was kept. The bound keeps a cut
   * message from reaching into unrelated lines.
   */
  describe('a value over more than one line', () => {
    it.each([
      [
        'a MySQL duplicate',
        "Duplicate entry 'line1\nada-second@example.com' for key 'users.email'",
        `Duplicate entry '${R}' for key 'users.email'`,
      ],
      [
        'a MySQL duplicate in a stack, its frames kept',
        "QueryFailedError: Duplicate entry 'line1\nline2\nada-third@example.com' for key 'users.email'\n    at Query.onResult (query.js:90:20)",
        `QueryFailedError: Duplicate entry '${R}' for key 'users.email'\n    at Query.onResult (query.js:90:20)`,
      ],
      [
        'a Postgres value of the wrong type',
        'invalid input syntax for type integer: "forty\ntwo-secret"',
        `invalid input syntax for type integer: "${R}"`,
      ],
      [
        "a Postgres key's detail",
        'Key (bio)=(first line\nada-second@example.com) already exists.',
        `Key (bio)=(${R}) already exists.`,
      ],
      [
        'a SQL Server duplicate',
        'The duplicate key value is (line1\nada-second@example.com).',
        `The duplicate key value is (${R}).`,
      ],
    ])('takes all of it out of %s', (_name, message, expected) => {
      expect(redactErrorValues(message, R)).toBe(expected);
    });

    it('reads each error of a text on its own line', () => {
      const text = [
        "Error: Duplicate entry 'ada@example.com' for key 'users.email'",
        '    at Query.onResult (query.js:90:20) {',
        `  sqlMessage: "Duplicate entry 'ada@example.com' for key 'users.email'",`,
        '}',
      ].join('\n');

      expect(redactErrorValues(text, R)).toBe(
        [
          `Error: Duplicate entry '${R}' for key 'users.email'`,
          '    at Query.onResult (query.js:90:20) {',
          `  sqlMessage: "Duplicate entry '${R}' for key 'users.email'",`,
          '}',
        ].join('\n'),
      );
    });

    it('does not reach past its bound for the closing text', () => {
      const frames = Array.from({ length: 6 }, (_, i) => `    at frame${i} (app.js:${i}:1)`);
      const text = [
        "Duplicate entry 'cut-short",
        ...frames,
        "Duplicate entry 'x' for key 'users.email'",
      ].join('\n');

      expect(redactErrorValues(text, R)).toBe(
        [`Duplicate entry '${R}`, ...frames, `Duplicate entry '${R}' for key 'users.email'`].join(
          '\n',
        ),
      );
    });

    it('does not reach past a thousand characters for it', () => {
      const long = 'x'.repeat(1200);
      const text = `Duplicate entry 'cut-short\n${long}' for key 'users.email'`;

      expect(redactErrorValues(text, R)).toBe(
        `Duplicate entry '${R}\n${long}' for key 'users.email'`,
      );
    });

    it.each([
      [
        'a column',
        'Migrating column "status" on table orders\nERROR: column "ada@example.com" does not exist',
        `Migrating column "status" on table orders\nERROR: column "${R}" does not exist`,
      ],
      [
        'a number',
        'Feature flag value "checkout_v2" is on\nERROR: value "99999999999" is out of range for type integer',
        `Feature flag value "checkout_v2" is on\nERROR: value "${R}" is out of range for type integer`,
      ],
    ])('reads %s on its own line only', (_name, text, expected) => {
      expect(redactErrorValues(text, R)).toBe(expected);
    });
  });

  it.each([
    'duplicate key value violates unique constraint "nl_err_users_email_key"',
    'value too long for type character varying(3)',
    'invalid input syntax for type json',
    "Data too long for column 'code' at row 1",
    "Data truncated for column 'role' at row 1",
    'SQLITE_CONSTRAINT: UNIQUE constraint failed: users.email',
    'P2002: Unique constraint failed on the fields: (`email`)',
    'insert or update on table "nl_err_child" violates foreign key constraint "nl_err_child_user_id_fkey"',
    'update or delete on table "nl_err_users" violates foreign key constraint "nl_err_child_user_id_fkey" on table "nl_err_child"',
    'null value in column "name" of relation "nl_err_users" violates not-null constraint',
    'new row for relation "nl_err_users" violates check constraint "nl_err_users_age_check"',
    'check constraint "nl_err_users_age_check" of relation "nl_err_users" is violated by some row',
    'column "name" of relation "nl_err_users" contains null values',
    'conflicting key value violates exclusion constraint "nl_err_bookings_room_during_excl"',
  ])('leaves a message that quotes no value as it was: %s', (message) => {
    expect(redactErrorValues(message, R)).toBe(message);
  });

  it('uses the configured replacement', () => {
    expect(redactErrorValues('invalid input syntax for type integer: "x"', '[hidden]')).toBe(
      'invalid input syntax for type integer: "[hidden]"',
    );
  });

  /**
   * MongoDB names the index and then prints the key it clashed on as a
   * document: the field names are what the line is read for, the values are
   * the application's data.
   */
  describe("MongoDB's duplicate key", () => {
    it.each(MONGO_CASES)(
      'keeps the field names of %s, and none of the values',
      (_name, message, expected) => {
        expect(redactErrorValues(message, R)).toBe(expected);
      },
    );
  });
});

/**
 * The one test every log line is given before it is read: what precedes each
 * value, for every shape and MongoDB's key. A message it let through would be
 * stored as it was, so every message a redaction changes has to pass it.
 */
describe('mayQuoteErrorValues', () => {
  it.each([...SHAPE_CASES, ...MONGO_CASES])(
    'lets nothing past that %s is redacted from',
    (_name, message, expected) => {
      expect(expected).not.toBe(message);
      expect(mayQuoteErrorValues(message)).toBe(true);
    },
  );

  it('lets an ordinary line through', () => {
    expect(mayQuoteErrorValues('Order 4821 shipped to warehouse eu-west-2 for customer 1934')).toBe(
      false,
    );
  });
});
