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
import { redactErrorValues } from '../../../watchers/query/error-values';

const R = '***REDACTED***';

describe('redactErrorValues', () => {
  it.each([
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
  ])('takes the value out of %s', (_name, message, expected) => {
    expect(redactErrorValues(message, R)).toBe(expected);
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
  ])('leaves a message that quotes no value as it was: %s', (message) => {
    expect(redactErrorValues(message, R)).toBe(message);
  });

  it('uses the configured replacement', () => {
    expect(redactErrorValues('invalid input syntax for type integer: "x"', '[hidden]')).toBe(
      'invalid input syntax for type integer: "[hidden]"',
    );
  });
});
