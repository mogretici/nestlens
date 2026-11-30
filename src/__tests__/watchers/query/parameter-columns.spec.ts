/**
 * Which column each parameter of a statement is bound to, read off the SQL.
 *
 * Parameters are positional — `["a@b.c", "$2b$10$…"]` — so a masking term,
 * which matches a name, had nothing to match and every value was stored as it
 * was sent (CekuApp, 0.21.0). The statement names the column beside each
 * placeholder in the shapes ORMs write, and that name is what a term can match.
 */
import { describe, it, expect } from 'vitest';
import {
  cachedParameterColumns,
  parameterColumns,
  parameterColumnsCacheSize,
  PARAMETER_COLUMNS_CACHE_SIZE,
} from '../../../watchers/query/parameter-columns';

const named = (sql: string): Record<number, readonly string[]> =>
  Object.fromEntries(parameterColumns(sql).columns);

describe('parameterColumns', () => {
  it.each([
    [
      'TypeORM, Postgres',
      'SELECT "User"."id" AS "User_id" FROM "user" "User" WHERE (("User"."email" = $1)) LIMIT 1',
      { 0: ['email'] },
    ],
    [
      'Prisma, Postgres',
      'SELECT "public"."User"."id" FROM "public"."User" WHERE ("public"."User"."email" = $1 AND 1=1) LIMIT $2 OFFSET $3',
      { 0: ['email'], 1: ['LIMIT'], 2: ['OFFSET'] },
    ],
    [
      'Prisma, MySQL',
      'SELECT `ceku`.`User`.`id` FROM `ceku`.`User` WHERE `ceku`.`User`.`email` = ? LIMIT ? OFFSET ?',
      { 0: ['email'], 1: ['LIMIT'], 2: ['OFFSET'] },
    ],
    [
      'TypeORM, SQLite',
      'SELECT "User"."id" FROM "user" "User" WHERE "User"."email" = ? AND "User"."password" = ?',
      { 0: ['email'], 1: ['password'] },
    ],
    ['a bare column', 'SELECT * FROM users WHERE token = $1', { 0: ['token'] }],
    ['a bracketed column', 'SELECT * FROM [users] WHERE [users].[token] = @0', { 0: ['token'] }],
    ['a SQLite numbered placeholder', 'SELECT * FROM users WHERE token = ?1', { 0: ['token'] }],
  ])('names the column a comparison binds: %s', (_name, sql, expected) => {
    expect(named(sql)).toEqual(expected);
  });

  it('names the column when the placeholder comes first', () => {
    expect(named('SELECT * FROM users WHERE $1 = "users"."token"')).toEqual({ 0: ['token'] });
  });

  it.each(['<>', '!=', '<', '>', '<=', '>=', 'LIKE', 'ILIKE', 'NOT LIKE', 'not ilike'])(
    'reads %s as a comparison',
    (operator) => {
      expect(named(`SELECT * FROM users WHERE "email" ${operator} $1`)).toEqual({ 0: ['email'] });
    },
  );

  it('names a placeholder through its cast', () => {
    expect(named('UPDATE "user" SET "password" = $1::text WHERE "id" = $2')).toEqual({
      0: ['password'],
      1: ['id'],
    });
  });

  it('names every value of an IN list, and of NOT IN', () => {
    expect(named('SELECT * FROM t WHERE "email" IN ($1, $2,$3) AND "token" NOT IN ($4)')).toEqual({
      0: ['email'],
      1: ['email'],
      2: ['email'],
      3: ['token'],
    });
    expect(named('SELECT * FROM t WHERE "token" NOT IN (?, ?)')).toEqual({
      0: ['token'],
      1: ['token'],
    });
  });

  it('names ANY and ALL', () => {
    expect(named('SELECT * FROM t WHERE "email" = ANY($1) OR "token" <> ALL ($2)')).toEqual({
      0: ['email'],
      1: ['token'],
    });
  });

  it('names both ends of a BETWEEN', () => {
    expect(named('SELECT * FROM t WHERE "born" BETWEEN $1 AND $2')).toEqual({
      0: ['born'],
      1: ['born'],
    });
  });

  it('names an INSERT by its column list, row by row', () => {
    expect(
      named(
        'INSERT INTO "user"("email", "password", "createdAt") VALUES ($1, $2, DEFAULT), ($3, $4, DEFAULT) RETURNING "id"',
      ),
    ).toEqual({ 0: ['email'], 1: ['password'], 2: ['email'], 3: ['password'] });
  });

  it('names a MySQL INSERT and an upsert', () => {
    expect(
      named(
        'INSERT INTO `User` (`email`,`password`) VALUES (?,?) ON DUPLICATE KEY UPDATE `password` = ?',
      ),
    ).toEqual({ 0: ['email'], 1: ['password'], 2: ['password'] });
    expect(
      named(
        'INSERT INTO "public"."User" ("email","token") VALUES ($1,$2) ON CONFLICT ("email") DO UPDATE SET "token" = $3',
      ),
    ).toEqual({ 0: ['email'], 1: ['token'], 2: ['token'] });
  });

  it('leaves an INSERT value that is not a placeholder of its own alone', () => {
    expect(
      named(
        'INSERT INTO "user"("email", "password") VALUES (lower($1), crypt($2, gen_salt(\'bf\')))',
      ),
    ).toEqual({});
  });

  it('gives a numbered placeholder used twice both names', () => {
    expect(named('SELECT * FROM t WHERE "email" = $1 OR "backup_email" = $1')).toEqual({
      0: ['email', 'backup_email'],
    });
  });

  it('names nothing it cannot see a column beside', () => {
    expect(
      named(
        'SELECT * FROM t WHERE lower("email") = lower($1) AND "data"->>\'token\' = $2 LIMIT $3',
      ),
    ).toEqual({ 2: ['LIMIT'] });
  });

  it('reads placeholders the way the database does: not inside quotes or comments', () => {
    expect(
      named(
        `SELECT '?', "a?b" FROM t /* "token" = ? */ WHERE "note" = 'x = ?' AND "email" = ? -- "token" = ?`,
      ),
    ).toEqual({ 0: ['email'] });
  });

  it('counts a doubled quote as one character', () => {
    expect(named(`SELECT * FROM t WHERE "note" = 'it''s' AND "token" = ?`)).toEqual({
      0: ['token'],
    });
  });

  it('reads a Postgres cast as a cast, not a named parameter', () => {
    expect(named('SELECT $1::text AS x FROM t WHERE "token" = $2::text')).toEqual({ 1: ['token'] });
  });

  it('gives up on a statement mixing placeholder styles', () => {
    expect(named('SELECT * FROM t WHERE "email" = $1 AND "token" = ?')).toEqual({});
  });

  it('names nothing in an unterminated statement', () => {
    expect(named(`SELECT * FROM t WHERE "token" = ? AND "note" = 'oops`)).toEqual({});
  });

  it('names nothing in an operation name or an empty statement', () => {
    expect(named('User.findMany')).toEqual({});
    expect(named('')).toEqual({});
  });

  it('remembers a statement it has read, and only so many of them', () => {
    const sql = 'SELECT * FROM t WHERE "token" = ?';
    expect(cachedParameterColumns(sql)).toBe(cachedParameterColumns(sql));

    for (let i = 0; i < PARAMETER_COLUMNS_CACHE_SIZE + 10; i += 1) {
      cachedParameterColumns(`SELECT * FROM t${i} WHERE "token" = ?`);
    }
    expect(parameterColumnsCacheSize()).toBe(PARAMETER_COLUMNS_CACHE_SIZE);
  });

  /**
   * Reading a list once per `(` that opens one walked to its end each time:
   * 5,000 nested `IN (` took 552 ms and 20,000 unclosed ones 7.8 s, on the
   * event loop of the query that sent them.
   */
  it('reads nested and unclosed lists in time proportional to the statement', () => {
    const nested = `SELECT * FROM t WHERE "a" IN (${'"a" IN ('.repeat(5_000)}$1${')'.repeat(5_001)}`;
    const unclosed = `SELECT * FROM t WHERE ${'"a" IN ('.repeat(20_000)}$1`;

    const started = performance.now();
    const read = parameterColumns(nested);
    parameterColumns(unclosed);
    const elapsed = performance.now() - started;

    expect(read.columns.get(0)).toEqual(['a']);
    expect(elapsed).toBeLessThan(250);
  });

  it('lists every name a statement mentions, quoted, bare or as a key', () => {
    const { names } = parameterColumns(
      `SELECT "User"."email", data->>'apiKey' FROM users WHERE lower(token) = $1`,
    );

    expect(names).toEqual(expect.arrayContaining(['User', 'email', 'apiKey', 'users', 'token']));
  });

  it('says when it could not read a statement, and still lists its words', () => {
    const read = parameterColumns(`SELECT * FROM t WHERE "secret" = $1 AND "note" = 'oops`);

    expect(read.complete).toBe(false);
    expect(read.names).toContain('secret');
  });
});
