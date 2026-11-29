/**
 * What makes two statements "the same query run again" for N+1 detection.
 *
 * An N+1 is one statement run once per row of an earlier result, each time
 * with a different value. Grouping by the text as written would see a
 * hundred distinct queries; grouping too loosely would call two different
 * queries one. The fingerprint keeps the statement's structure and drops
 * every value: literals, placeholders, the length of an `IN` list, comments
 * and the spelling of whitespace and keywords.
 */
import { describe, it, expect } from 'vitest';
import { sqlFingerprint } from '../../../watchers/query/sql-fingerprint';

describe('sqlFingerprint', () => {
  it.each([
    [
      'Postgres placeholders',
      'SELECT "User"."id" FROM "user" "User" WHERE "User"."id" = $1 AND "User"."org" = $12',
      'select "user"."id" from "user" "user" where "user"."id" = ? and "user"."org" = ?',
    ],
    [
      'MySQL and SQLite placeholders',
      'SELECT `id` FROM `post` WHERE `authorId` = ? LIMIT ?',
      'select `id` from `post` where `authorid` = ? limit ?',
    ],
    [
      'named placeholders',
      'SELECT * FROM t WHERE a = :id AND b = :other_id',
      'select * from t where a = ? and b = ?',
    ],
    [
      'MSSQL placeholders',
      'SELECT * FROM t WHERE a = @0 AND b = @name',
      'select * from t where a = ? and b = ?',
    ],
    [
      'a Postgres cast is not a named placeholder',
      'SELECT $1::int, a::text FROM t',
      'select ?::int, a::text from t',
    ],
    [
      'IN lists of any length',
      'SELECT * FROM t WHERE id IN ($1, $2, $3)',
      'select * from t where id in (?)',
    ],
    [
      'IN lists of literals',
      'select * from t where id in (1,2,3,4,5)',
      'select * from t where id in (?)',
    ],
    ['IN lists of one', 'SELECT * FROM t WHERE id IN (?)', 'select * from t where id in (?)'],
    [
      'multi-row VALUES',
      'INSERT INTO t (a, b) VALUES (?, ?), (?, ?), (?, ?)',
      'insert into t (a, b) values (?)',
    ],
    ['string literals', "SELECT * FROM t WHERE name = 'Ada'", 'select * from t where name = ?'],
    [
      'a doubled quote inside a string',
      "SELECT * FROM t WHERE name = 'O''Brien' AND x = 1",
      'select * from t where name = ? and x = ?',
    ],
    [
      'a backslash-escaped quote inside a string',
      "SELECT * FROM t WHERE name = 'O\\'Brien' AND x = 1",
      'select * from t where name = ? and x = ?',
    ],
    [
      'a string holding comment markers',
      "SELECT * FROM t WHERE a = '-- not a comment' AND b = '/* nor this */'",
      'select * from t where a = ? and b = ?',
    ],
    ['dollar-quoted strings', "SELECT $$it's$$, $tag$x$tag$ FROM t", 'select ?, ? from t'],
    [
      'integers, decimals, exponents and hex',
      'SELECT * FROM t WHERE a = 42 AND b = 3.14 AND c = 1e-5 AND d = 0x1F',
      'select * from t where a = ? and b = ? and c = ? and d = ?',
    ],
    [
      'digits inside identifiers stay',
      'SELECT t1.col2 FROM table3 t1',
      'select t1.col2 from table3 t1',
    ],
    [
      'booleans',
      'SELECT * FROM t WHERE active = TRUE OR deleted = false',
      'select * from t where active = ? or deleted = ?',
    ],
    [
      'NULL stays, it is structure',
      'SELECT * FROM t WHERE a IS NULL',
      'select * from t where a is null',
    ],
    ['line comments', 'SELECT * -- the lot\nFROM t', 'select * from t'],
    [
      'block comments, sqlcommenter included',
      "SELECT * FROM t /*traceparent='00-abc-01'*/",
      'select * from t',
    ],
    [
      'whitespace and case',
      '  select\n\t*   FROM\r\n  T  WHERE  A=1 ',
      'select * from t where a=?',
    ],
    ['an unterminated string ends the statement', "SELECT 'abc", 'select ?'],
  ])('%s', (_name, sql, expected) => {
    expect(sqlFingerprint(sql)).toBe(expected);
  });

  it('gives one fingerprint to the same statement run with different values', () => {
    const one = sqlFingerprint('SELECT * FROM "order_item" WHERE "orderId" = 1');
    const two = sqlFingerprint('SELECT * FROM "order_item" WHERE "orderId" = 27');
    const three = sqlFingerprint('SELECT * FROM "order_item" WHERE "orderId" = $1');

    expect(one).toBe(two);
    expect(two).toBe(three);
  });

  it('keeps different statements apart', () => {
    expect(sqlFingerprint('SELECT * FROM product WHERE id = 1')).not.toBe(
      sqlFingerprint('SELECT * FROM product WHERE sku = 1'),
    );
    expect(sqlFingerprint('SELECT * FROM a')).not.toBe(sqlFingerprint('SELECT * FROM b'));
  });

  it('bounds a very long statement and still keeps two of them apart', () => {
    const columns = Array.from({ length: 2000 }, (_, i) => `c${i}`).join(', ');
    const long = sqlFingerprint(`SELECT ${columns} FROM a`);
    const other = sqlFingerprint(`SELECT ${columns} FROM b`);

    expect(long.length).toBeLessThanOrEqual(1100);
    expect(long).not.toBe(other);
    expect(sqlFingerprint(`SELECT ${columns} FROM a`)).toBe(long);
  });
});
