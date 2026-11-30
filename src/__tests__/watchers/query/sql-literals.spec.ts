/**
 * A statement's inlined literals, replaced with `?`.
 *
 * Where parameters are not recorded, a value written into the SQL itself —
 * `WHERE email = 'ada@example.com'`, a raw query, a migration, an ORM's
 * inlined `LIMIT` — was still stored in the statement. OpenTelemetry's
 * database conventions record `db.query.text` with every literal replaced by a
 * placeholder unless the statement is parameterised; this does the same.
 */
import { describe, it, expect } from 'vitest';
import {
  cachedRemoveSqlLiterals,
  removeSqlLiterals,
  sanitisedSqlCacheSize,
  SANITISED_SQL_CACHE_SIZE,
} from '../../../watchers/query/sql-literals';

const text = (sql: string): string => removeSqlLiterals(sql).text;

describe('removeSqlLiterals', () => {
  it.each([
    ["SELECT * FROM users WHERE email = 'ada@example.com'", 'SELECT * FROM users WHERE email = ?'],
    ["SELECT * FROM t WHERE note = 'it''s'", 'SELECT * FROM t WHERE note = ?'],
    [
      "SELECT * FROM t WHERE a = N'unicode' OR b = X'0fa3' OR c = B'101'",
      'SELECT * FROM t WHERE a = ? OR b = ? OR c = ?',
    ],
    ["SELECT * FROM t WHERE a = E'line\\nbreak \\' quote'", 'SELECT * FROM t WHERE a = ?'],
    ['SELECT $$dollar secret$$, $tag$tagged secret$tag$', 'SELECT ?, ?'],
    [
      'SELECT * FROM t WHERE id = 42 AND score > -3.5e2 AND mask = 0x1F',
      'SELECT * FROM t WHERE id = ? AND score > -? AND mask = ?',
    ],
    ['SELECT * FROM t LIMIT 10 OFFSET 20', 'SELECT * FROM t LIMIT ? OFFSET ?'],
    [
      "INSERT INTO t (a, b) VALUES ('x', 2), ('y', 3)",
      'INSERT INTO t (a, b) VALUES (?, ?), (?, ?)',
    ],
  ])('replaces the literals of %s', (sql, expected) => {
    expect(removeSqlLiterals(sql)).toEqual({ text: expected, removed: true });
  });

  it.each([
    'SELECT "User"."id", "t1"."name2" FROM "public"."User" "t1" WHERE "User"."email" = $1 LIMIT $2',
    'SELECT `ceku`.`User`.`id` FROM `ceku`.`User` WHERE `ceku`.`User`.`email` = ? LIMIT ? OFFSET ?',
    'INSERT INTO "user"("email", "password") VALUES ($1, $2) RETURNING "id"',
    'SELECT * FROM t WHERE a = ?1 AND b = @0 AND c = :name',
    'SELECT col_1, t2.x3 FROM t2',
  ])('leaves a statement with no literals as it is: %s', (sql) => {
    expect(removeSqlLiterals(sql)).toEqual({ text: sql, removed: false });
  });

  it('keeps a Prisma statement whole but its `1=1`', () => {
    expect(
      text(
        'SELECT "public"."User"."id" FROM "public"."User" WHERE ("public"."User"."email" = $1 AND 1=1) LIMIT $2 OFFSET $3',
      ),
    ).toBe(
      'SELECT "public"."User"."id" FROM "public"."User" WHERE ("public"."User"."email" = $1 AND ?=?) LIMIT $2 OFFSET $3',
    );
  });

  it('reads quotes inside comments as comment, and keeps the comment', () => {
    expect(text("SELECT 1 /* it's 'x' */ FROM t -- don't\nWHERE a = 'b'")).toBe(
      "SELECT ? /* it's 'x' */ FROM t -- don't\nWHERE a = ?",
    );
  });

  it('takes a double-quoted string as one in a statement that quotes names with backticks', () => {
    expect(text('SELECT * FROM `users` WHERE `email` = "ada@example.com"')).toBe(
      'SELECT * FROM `users` WHERE `email` = ?',
    );
  });

  it('takes a double-quoted run that cannot be a name as a string', () => {
    expect(text('SELECT * FROM users WHERE email = "ada@example.com"')).toBe(
      'SELECT * FROM users WHERE email = ?',
    );
  });

  describe('what it cannot read safely is not recorded', () => {
    it.each([
      ["SELECT * FROM t WHERE a = 'unterminated secret", 'SELECT * FROM t WHERE a = ?'],
      ["SELECT * FROM t WHERE a = 'C:\\' AND b = 'secret'", 'SELECT * FROM t WHERE a = ?'],
      ['SELECT $x$never closed secret', 'SELECT ?'],
      ['SELECT * FROM t /* never closed secret', 'SELECT * FROM t ?'],
      ['SELECT "never closed secret', 'SELECT ?'],
    ])('%s', (sql, expected) => {
      expect(removeSqlLiterals(sql)).toEqual({ text: expected, removed: true });
    });
  });

  it('reads in time proportional to the statement', () => {
    const values = Array.from({ length: 20_000 }, (_, i) => `('name-${i}', ${i})`).join(', ');
    const started = performance.now();
    const { text: sanitised } = removeSqlLiterals(`INSERT INTO t (a, b) VALUES ${values}`);
    const elapsed = performance.now() - started;

    expect(sanitised).not.toContain('name-');
    expect(elapsed).toBeLessThan(250);
  });

  it('remembers a statement it has sanitised, and only so many of them', () => {
    const sql = "SELECT * FROM t WHERE a = 'x'";
    expect(cachedRemoveSqlLiterals(sql)).toBe(cachedRemoveSqlLiterals(sql));

    for (let i = 0; i < SANITISED_SQL_CACHE_SIZE + 10; i += 1) {
      cachedRemoveSqlLiterals(`SELECT * FROM t${i} WHERE a = 'x'`);
    }
    expect(sanitisedSqlCacheSize()).toBe(SANITISED_SQL_CACHE_SIZE);
  });
});
