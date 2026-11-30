/**
 * A statement's inlined literals, replaced with `?`.
 *
 * Where parameters are not recorded, a value written into the SQL itself —
 * `WHERE email = 'ada@example.com'`, a raw query, a migration, an ORM's
 * inlined `LIMIT` — was still stored in the statement. OpenTelemetry's
 * database conventions record `db.query.text` with every literal replaced by a
 * placeholder unless the statement is parameterised; this does the same.
 *
 * Read in the dialect of the connection that ran it: what `"…"` and `#` mean
 * is not the same on Postgres as on MySQL, and reading one as the other kept
 * values — `WHERE token = "abc123"` on MySQL, a quote inside a `#` comment
 * shifting every string after it.
 */
import { describe, it, expect } from 'vitest';
import {
  cachedRemoveSqlLiterals,
  removeSqlLiterals,
  sanitisedSqlCacheSize,
  SANITISED_SQL_CACHE_SIZE,
  SqlDialect,
} from '../../../watchers/query/sql-literals';

const text = (sql: string, dialect?: SqlDialect): string => removeSqlLiterals(sql, dialect).text;

describe('removeSqlLiterals', () => {
  it.each<[string, string, SqlDialect | undefined]>([
    [
      "SELECT * FROM users WHERE email = 'ada@example.com'",
      'SELECT * FROM users WHERE email = ?',
      undefined,
    ],
    ["SELECT * FROM t WHERE note = 'it''s'", 'SELECT * FROM t WHERE note = ?', 'postgres'],
    [
      "SELECT * FROM t WHERE a = N'unicode' OR b = X'0fa3' OR c = B'101'",
      'SELECT * FROM t WHERE a = ? OR b = ? OR c = ?',
      'mysql',
    ],
    [
      "SELECT * FROM t WHERE a = E'line\\nbreak \\' quote'",
      'SELECT * FROM t WHERE a = ?',
      'postgres',
    ],
    ['SELECT $$dollar secret$$, $tag$tagged secret$tag$', 'SELECT ?, ?', 'postgres'],
    [
      'SELECT * FROM t WHERE id = 42 AND score > -3.5e2 AND mask = 0x1F',
      'SELECT * FROM t WHERE id = ? AND score > -? AND mask = ?',
      undefined,
    ],
    ['SELECT * FROM t LIMIT 10 OFFSET 20', 'SELECT * FROM t LIMIT ? OFFSET ?', 'sqlite'],
    [
      "INSERT INTO t (a, b) VALUES ('x', 2), ('y', 3)",
      'INSERT INTO t (a, b) VALUES (?, ?), (?, ?)',
      'mysql',
    ],
  ])('replaces the literals of %s', (sql, expected, dialect) => {
    expect(removeSqlLiterals(sql, dialect)).toEqual({ text: expected, removed: true });
  });

  it.each<[string, SqlDialect | undefined]>([
    [
      'SELECT "User"."id", "t1"."name2" FROM "public"."User" "t1" WHERE "User"."email" = $1 LIMIT $2',
      'postgres',
    ],
    [
      'SELECT `ceku`.`User`.`id` FROM `ceku`.`User` WHERE `ceku`.`User`.`email` = ? LIMIT ? OFFSET ?',
      'mysql',
    ],
    ['INSERT INTO "user"("email", "password") VALUES ($1, $2) RETURNING "id"', 'postgres'],
    ['SELECT * FROM t WHERE a = ?1 AND b = @0 AND c = :name', undefined],
    ['SELECT col_1, t2.x3 FROM t2', undefined],
  ])('leaves a statement with no literals as it is: %s', (sql, dialect) => {
    expect(removeSqlLiterals(sql, dialect)).toEqual({ text: sql, removed: false });
  });

  it('keeps a Prisma statement whole but its `1=1`', () => {
    expect(
      text(
        'SELECT "public"."User"."id" FROM "public"."User" WHERE ("public"."User"."email" = $1 AND 1=1) LIMIT $2 OFFSET $3',
        'postgres',
      ),
    ).toBe(
      'SELECT "public"."User"."id" FROM "public"."User" WHERE ("public"."User"."email" = $1 AND ?=?) LIMIT $2 OFFSET $3',
    );
  });

  describe('on Postgres', () => {
    it('keeps every quoted identifier, words or not', () => {
      expect(
        text(`SELECT * FROM "order-items" WHERE "Created At" > '2024-01-01'`, 'postgres'),
      ).toBe('SELECT * FROM "order-items" WHERE "Created At" > ?');
    });

    it('reads a backslash in a string as a character, and # as an operator', () => {
      expect(
        text(`SELECT data #> '{a,b}' FROM t WHERE path = 'C:\\' AND note = 'secret'`, 'postgres'),
      ).toBe('SELECT data #> ? FROM t WHERE path = ? AND note = ?');
    });
  });

  describe('on MySQL', () => {
    it.each([
      ['SELECT * FROM t WHERE token = "abc123"', 'SELECT * FROM t WHERE token = ?'],
      [
        'UPDATE t SET status = "active", api_key = "sk_live_abc"',
        'UPDATE t SET status = ?, api_key = ?',
      ],
      ["SELECT * FROM t WHERE a = 'it\\'s' AND b = 'x'", 'SELECT * FROM t WHERE a = ? AND b = ?'],
    ])('takes every double-quoted run as a string: %s', (sql, expected) => {
      expect(text(sql, 'mysql')).toBe(expected);
    });

    it('reads # as a comment, whose quote opens nothing', () => {
      expect(
        text("SELECT * FROM t # it's a comment\nWHERE email = 'ada@example.com'", 'mysql'),
      ).toBe('SELECT * FROM t /* ? */\nWHERE email = ?');
    });
  });

  describe('on SQLite', () => {
    it('keeps a double-quoted name where DQS is off, as better-sqlite3 builds it', () => {
      expect(text(`SELECT "User"."id" FROM "User" WHERE "email" = 'a@b.c'`, 'sqlite')).toBe(
        'SELECT "User"."id" FROM "User" WHERE "email" = ?',
      );
    });

    it('takes every double-quoted run as a string where DQS may be on', () => {
      expect(text('SELECT * FROM t WHERE token = "abc123"', 'sqlite-dqs')).toBe(
        'SELECT * FROM t WHERE token = ?',
      );
    });
  });

  describe('where the dialect is not known', () => {
    it.each([
      ["SELECT * FROM t # it's a comment\nWHERE email = 'ada@example.com'", 'SELECT * FROM t ?'],
      ['SELECT * FROM t WHERE token = "abc123"', 'SELECT * FROM t WHERE token = ?'],
    ])('stops at a # or a double-quoted run it cannot read: %s', (sql, expected) => {
      expect(removeSqlLiterals(sql)).toEqual({ text: expected, removed: true });
    });

    it('reads a statement quoting names with backticks as MySQL', () => {
      expect(text('SELECT * FROM `users` WHERE `email` = "ada@example.com"')).toBe(
        'SELECT * FROM `users` WHERE `email` = ?',
      );
    });
  });

  describe('comments', () => {
    it.each<[string, string, SqlDialect]>([
      ["SELECT 1 /* user=ada@example.com it's */ FROM t", 'SELECT ? /* ? */ FROM t', 'postgres'],
      [
        "SELECT 1 FROM t -- traceparent='00-abc'\nWHERE a = 'b'",
        'SELECT ? FROM t /* ? */\nWHERE a = ?',
        'postgres',
      ],
      ['SELECT 1 FROM t # user=ada', 'SELECT ? FROM t /* ? */', 'mysql'],
      ['SELECT 1 FROM t --\nWHERE a = 1', 'SELECT ? FROM t /* ? */\nWHERE a = ?', 'postgres'],
    ])('keep their place and lose their contents: %s', (sql, expected, dialect) => {
      expect(removeSqlLiterals(sql, dialect)).toEqual({ text: expected, removed: true });
    });

    it('an empty comment says nothing to remove', () => {
      expect(removeSqlLiterals('SELECT a /**/ FROM t', 'postgres')).toEqual({
        text: 'SELECT a /**/ FROM t',
        removed: false,
      });
    });
  });

  describe('what it cannot read safely is not recorded', () => {
    it.each<[string, string, SqlDialect | undefined]>([
      ["SELECT * FROM t WHERE a = 'unterminated secret", 'SELECT * FROM t WHERE a = ?', 'postgres'],
      [
        "SELECT * FROM t WHERE a = 'C:\\' AND b = 'secret'",
        'SELECT * FROM t WHERE a = ?',
        undefined,
      ],
      ['SELECT $x$never closed secret', 'SELECT ?', 'postgres'],
      ['SELECT * FROM t /* never closed secret', 'SELECT * FROM t ?', 'mysql'],
      ['SELECT "never closed secret', 'SELECT ?', 'postgres'],
    ])('%s', (sql, expected, dialect) => {
      expect(removeSqlLiterals(sql, dialect)).toEqual({ text: expected, removed: true });
    });
  });

  it('reads in time proportional to the statement', () => {
    const values = Array.from({ length: 20_000 }, (_, i) => `('name-${i}', ${i})`).join(', ');
    const started = performance.now();
    const { text: sanitised } = removeSqlLiterals(`INSERT INTO t (a, b) VALUES ${values}`, 'mysql');
    const elapsed = performance.now() - started;

    expect(sanitised).not.toContain('name-');
    expect(elapsed).toBeLessThan(250);
  });

  it('remembers a statement it has sanitised, per dialect, and only so many of them', () => {
    const sql = 'SELECT * FROM t WHERE a = "x"';
    expect(cachedRemoveSqlLiterals(sql, 'postgres')).toBe(cachedRemoveSqlLiterals(sql, 'postgres'));
    expect(cachedRemoveSqlLiterals(sql, 'postgres').text).not.toBe(
      cachedRemoveSqlLiterals(sql, 'mysql').text,
    );

    for (let i = 0; i < SANITISED_SQL_CACHE_SIZE + 10; i += 1) {
      cachedRemoveSqlLiterals(`SELECT * FROM t${i} WHERE a = 'x'`, 'mysql');
    }
    expect(sanitisedSqlCacheSize()).toBe(SANITISED_SQL_CACHE_SIZE);
  });
});
