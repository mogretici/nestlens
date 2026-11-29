/**
 * Which recorded statements NestLens will ask the database to plan.
 *
 * EXPLAIN is sent to the application's own database, on the application's
 * own connection, so what is sent has to be exactly one statement that only
 * reads. The check runs on the server over the statement as recorded — the
 * request names an entry, never SQL — and refuses anything else, whatever a
 * literal, a quoted name or a comment says.
 */
import { describe, it, expect } from 'vitest';
import { explainableStatement } from '../../../../watchers/query/explain/explainable-statement';

const accepted = (sql: string, dialect: 'postgres' | 'mysql' | 'sqlite' = 'postgres') => {
  const result = explainableStatement(sql, dialect);
  if (!result.ok) throw new Error(`refused ${sql}: ${result.reason}`);
  return result;
};

const reasonFor = (sql: string, dialect: 'postgres' | 'mysql' | 'sqlite' = 'postgres') => {
  const result = explainableStatement(sql, dialect);
  return result.ok ? 'accepted' : result.reason;
};

describe('explainableStatement', () => {
  it.each([
    'SELECT * FROM "user" WHERE "id" = $1',
    'select `id` from `post` where `authorId` = ? limit ?',
    'WITH recent AS (SELECT * FROM orders WHERE created > $1) SELECT * FROM recent',
    '(SELECT 1) UNION (SELECT 2)',
    'SELECT "update", "delete" FROM "into"',
    'SELECT $$ it is $$ AS body',
    'SELECT replace(name, $1, $2) FROM t',
    'SELECT price$usd, a$b$c FROM t',
    'SELECT "café", naïve FROM t',
  ])('accepts %s', (sql) => {
    expect(accepted(sql).statement).toBe(sql);
  });

  it("accepts a ';' inside a literal on MySQL and SQLite", () => {
    for (const dialect of ['mysql', 'sqlite'] as const) {
      const sql = "SELECT * FROM t WHERE note = 'a; DROP TABLE t; --' AND x = 'DELETE FROM t'";
      expect(accepted(sql, dialect).statement).toBe(sql);
    }
  });

  // Measured on Postgres 17: `x$a$` reads as an identifier there, and was read
  // here as `x` and a dollar quote opening, so the whole of the middle was one
  // literal and the statement one SELECT. Sent without parameters, node-postgres
  // used the simple protocol, which runs every statement: COMMIT ended the
  // read-only transaction and the DELETE ran.
  it.each([
    'SELECT 1 AS x$a$; COMMIT; DELETE FROM victims; SELECT 1 AS y$a$',
    'SELECT 1 AS é$a$; COMMIT; DELETE FROM victims; SELECT 1 AS é$a$',
    'SELECT 1 AS x_$a$; COMMIT; DELETE FROM victims; SELECT 1 AS x_$a$',
    'SELECT 1 AS x9$a$; COMMIT; DELETE FROM victims; SELECT 1 AS x9$a$',
    'SELECT 1 AS x$$; COMMIT; DELETE FROM victims; SELECT 1 AS x$$',
  ])('refuses a second statement hidden behind an identifier that ends in $: %s', (sql) => {
    expect(reasonFor(sql)).not.toBe('accepted');
  });

  it.each([
    "SELECT * FROM t WHERE note = 'a; b'",
    'SELECT $$; DELETE FROM t$$ AS body',
    'SELECT $q$;$q$',
    'SELECT "a;b" FROM t',
    'SELECT 1 /* ; */',
  ])("refuses any ';' but a trailing one on Postgres, even inside quotes: %s", (sql) => {
    expect(reasonFor(sql)).toBe('several-statements');
  });

  it('drops one trailing semicolon', () => {
    expect(accepted('SELECT 1;  ').statement).toBe('SELECT 1');
  });

  it('sends a statement without its block comments', () => {
    expect(accepted("SELECT * FROM t /*traceparent='00-ab-01'*/").statement).toBe(
      'SELECT * FROM t',
    );
    expect(accepted('SELECT/**/1, 1').statement).toBe('SELECT 1, 1');
  });

  it.each([
    ['INSERT INTO t (a) VALUES ($1)', 'not-select'],
    ['UPDATE t SET a = $1', 'not-select'],
    ['DELETE FROM t', 'not-select'],
    ['DROP TABLE t', 'not-select'],
    ['CREATE TABLE t (a int)', 'not-select'],
    ['ALTER TABLE t ADD b int', 'not-select'],
    ['TRUNCATE t', 'not-select'],
    ['EXPLAIN ANALYZE SELECT 1', 'not-select'],
    ['User.findMany', 'not-select'],
    ['user.create', 'not-select'],
    ['', 'not-select'],
    ['WITH gone AS (DELETE FROM t RETURNING *) SELECT * FROM gone', 'writes'],
    ['WITH n AS (INSERT INTO t VALUES (1) RETURNING *) SELECT * FROM n', 'writes'],
    ['WITH u AS (UPDATE t SET a = 1 RETURNING *) SELECT 1', 'writes'],
    ['SELECT * INTO copy FROM t', 'writes'],
    ["SELECT * FROM t INTO OUTFILE '/tmp/x'", 'writes'],
    ['SELECT * FROM t FOR UPDATE', 'writes'],
    ['SELECT 1; DROP TABLE t', 'several-statements'],
    ['SELECT 1; SELECT 2', 'several-statements'],
    ['SELECT 1;;', 'several-statements'],
    ['SELECT 1 /* x */; DELETE FROM t', 'several-statements'],
    ['SELECT 1 -- trailing', 'line-comment'],
    ['SELECT 1 # mysql comment', 'line-comment'],
    ["SELECT 'unterminated", 'unterminated'],
    ['SELECT 1 /* unterminated', 'unterminated'],
    ['SELECT "unterminated', 'unterminated'],
  ])('refuses %s (%s)', (sql, reason) => {
    expect(reasonFor(sql)).toBe(reason);
  });

  // Postgres reads a backslash in '…' as a character, MySQL as an escape, so
  // a literal holding one can end in a different place on each — and a `;`
  // one reading hides inside a string is a second statement to the other.
  it.each(["SELECT 'a\\' ; DROP TABLE t; --'", "SELECT 'C:\\temp'", 'SELECT "a\\" FROM t'])(
    'refuses a backslash inside a quoted run: %s',
    (sql) => {
      // On Postgres the ';' rule may refuse it first; refused either way.
      expect(['backslash-in-quotes', 'several-statements']).toContain(reasonFor(sql));
      expect(reasonFor(sql, 'mysql')).toBe('backslash-in-quotes');
    },
  );

  it('reads $$ as a quote on Postgres only', () => {
    expect(reasonFor('SELECT $$; DROP TABLE t$$', 'mysql')).toBe('several-statements');
    expect(reasonFor('SELECT $$; DROP TABLE t$$', 'sqlite')).toBe('several-statements');
  });

  it('refuses a block comment that MySQL would run', () => {
    expect(reasonFor('SELECT 1 /*! , (SELECT SLEEP(5)) */')).toBe('executable-comment');
  });

  describe('placeholders', () => {
    it('counts numbered placeholders by the highest number', () => {
      expect(accepted('SELECT * FROM t WHERE a = $2 AND b = $1 AND c = $2').placeholders).toEqual({
        style: 'numbered',
        count: 2,
      });
    });

    it('counts question marks one each', () => {
      expect(accepted('SELECT * FROM t WHERE a = ? AND b = ?').placeholders).toEqual({
        style: 'positional',
        count: 2,
      });
    });

    it('does not count a ? or $1 inside a literal, or a Postgres ?| operator in a quoted name', () => {
      expect(accepted("SELECT '?', '$1', \"a?\" FROM t").placeholders).toEqual({
        style: 'none',
        count: 0,
      });
    });

    it('refuses both styles in one statement', () => {
      expect(reasonFor('SELECT * FROM t WHERE a = $1 AND b = ?')).toBe('mixed-placeholders');
    });
  });
});
