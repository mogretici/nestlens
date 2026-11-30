/**
 * Asking the database that ran a recorded query how it plans it.
 *
 * The plan comes from the DataSource or Prisma client that recorded the
 * query, on its own connection, so the decisions here are about what is sent
 * and how far it can reach: only a statement NestLens recorded, only one that
 * reads, never `EXPLAIN ANALYZE`, inside a read-only transaction where the
 * database has one, under a time limit, with an answer of bounded size. Off
 * in production unless switched on.
 *
 * These run against driver-shaped fakes, which record what each driver is
 * sent; the SQLite, Postgres and MySQL paths are also run against the real
 * databases (sql-explain.integration.spec.ts, sql-explain-real.spec.ts).
 */
import { afterEach, describe, it, expect, vi } from 'vitest';
import {
  ExplainError,
  QueryExplainService,
} from '../../../../watchers/query/explain/query-explain.service';
import { NestLensConfig } from '../../../../nestlens.config';
import { DataMaskerService } from '../../../../core/data-masker.service';
import { QueryEntry } from '../../../../types';

const entry = (payload: Partial<QueryEntry['payload']>, id = 7): QueryEntry => ({
  id,
  type: 'query',
  payload: {
    query: 'SELECT * FROM "user" WHERE "id" = $1',
    parameters: [1],
    duration: 120,
    slow: true,
    source: 'typeorm',
    connection: 'default',
    ...payload,
  },
});

/** A TypeORM DataSource whose query runner records what it is sent and answers like `type` does. */
const dataSource = (
  type: string,
  answer: (sql: string, parameters?: unknown[]) => unknown = () => [],
  options: Record<string, unknown> = {},
) => {
  const sent: { sql: string; parameters?: unknown[]; mode?: string }[] = [];
  const released = vi.fn();
  const run = async (sql: string, parameters?: unknown[]) => {
    sent.push({ sql, parameters });
    return answer(sql, parameters);
  };
  /** The driver's own client, as TypeORM's Postgres query runner hands it from connect(). */
  const client = {
    query: async (config: { text: string; values: unknown[]; queryMode?: string }) => {
      sent.push({ sql: config.text, parameters: config.values, mode: config.queryMode });
      return { rows: await answer(config.text, config.values) };
    },
  };
  return {
    sent,
    released,
    source: {
      options: { type, name: 'default', ...options },
      query: run,
      createQueryRunner: () => ({
        connect: async () => client,
        query: run,
        release: async () => released(),
      }),
    },
  };
};

const services: QueryExplainService[] = [];
const service = (config: NestLensConfig['watchers'] = { query: { explain: true } }) => {
  const subject = new QueryExplainService({ watchers: config }, new DataMaskerService());
  services.push(subject);
  return subject;
};

const refusal = async (work: Promise<unknown>): Promise<ExplainError> => {
  const error = await work.then(
    () => undefined,
    (thrown: unknown) => thrown,
  );
  if (!(error instanceof ExplainError))
    throw new Error(`expected an ExplainError, got ${String(error)}`);
  return error;
};

const PG_PLAN = [{ Plan: { 'Node Type': 'Index Scan', 'Relation Name': 'user' } }];

afterEach(() => {
  vi.unstubAllEnvs();
  vi.useRealTimers();
});

describe('QueryExplainService', () => {
  describe('when it is on', () => {
    it.each(['development', 'local', 'test'])('is on in %s by default', (environment) => {
      vi.stubEnv('NODE_ENV', environment);
      expect(service({ query: true }).enabled).toBe(true);
    });

    it.each(['production', 'staging'])(
      'is off in %s until that environment is listed, as replay is',
      async (environment) => {
        vi.stubEnv('NODE_ENV', environment);
        const off = service({ query: true });
        expect(off.enabled).toBe(false);
        const error = await refusal(off.explain(entry({})));
        expect(error.kind).toBe('disabled');
        expect(error.message).toContain(
          `Add '${environment}' to watchers.query.explain.allowedEnvironments`,
        );

        // `true` switches it on where it is allowed; it does not add an environment.
        expect(service({ query: { explain: true } }).enabled).toBe(false);
        expect(
          service({ query: { explain: { allowedEnvironments: [environment] } } }).enabled,
        ).toBe(true);
        expect(service({ query: { explain: { allowedEnvironments: null } } }).enabled).toBe(true);
      },
    );

    it('reads the environment from authorization.environmentVariable', () => {
      vi.stubEnv('NODE_ENV', 'development');
      vi.stubEnv('APP_ENV', 'production');
      const subject = new QueryExplainService(
        { watchers: { query: true }, authorization: { environmentVariable: 'APP_ENV' } },
        new DataMaskerService(),
      );
      expect(subject.enabled).toBe(false);
    });

    it('is off when switched off, and with the query watcher', () => {
      expect(service({ query: { explain: false } }).enabled).toBe(false);
      expect(service({ query: { explain: { enabled: false } } }).enabled).toBe(false);
      expect(service({ query: false }).enabled).toBe(false);
    });
  });

  describe('what it refuses', () => {
    it.each([
      ['INSERT INTO "user" ("name") VALUES ($1)', 'not-select'],
      ['UPDATE "user" SET "name" = $1', 'not-select'],
      ['DELETE FROM "user" WHERE "id" = $1', 'not-select'],
      ['SELECT 1; DROP TABLE "user"', 'several-statements'],
      ['WITH d AS (DELETE FROM "user" RETURNING *) SELECT * FROM d', 'writes'],
    ])('a statement that is not one read: %s', async (query, reason) => {
      const pg = dataSource('postgres');
      const subject = service();
      subject.registerDataSource('default', pg.source);

      const error = await refusal(subject.explain(entry({ query, parameters: ['x'] })));

      expect(error).toMatchObject({ kind: 'refused', reason });
      expect(pg.sent).toEqual([]);
    });

    it('an entry that is not a query', async () => {
      const error = await refusal(
        service().explain({ id: 3, type: 'log', payload: { level: 'log', message: 'x' } }),
      );
      expect(error).toMatchObject({ kind: 'refused', reason: 'not-a-query' });
    });

    it('a query whose text was masked', async () => {
      const subject = service();
      subject.registerDataSource('default', dataSource('postgres').source);

      const error = await refusal(subject.explain(entry({ query: '***REDACTED***' })));
      expect(error).toMatchObject({ kind: 'refused', reason: 'masked-query' });
    });

    /**
     * Recorded without its parameters, a statement has its literals replaced
     * with `?`: on MySQL and SQLite those read as placeholders with no values,
     * and Postgres would be sent a `?` it cannot parse. Neither is the
     * statement that ran.
     */
    it('a query recorded with its literals taken out', async () => {
      const subject = service();
      subject.registerDataSource('default', dataSource('postgres').source);

      const error = await refusal(
        subject.explain(entry({ query: 'SELECT * FROM t WHERE id = ?', literalsRemoved: true })),
      );
      expect(error).toMatchObject({ kind: 'refused', reason: 'literals-removed' });
    });

    it('a query from a connection it does not hold', async () => {
      const subject = service();
      subject.registerDataSource('default', dataSource('postgres').source);

      const error = await refusal(subject.explain(entry({ connection: 'reporting' })));
      expect(error).toMatchObject({ kind: 'refused', reason: 'unknown-connection' });
    });

    it('a Prisma query when more than one Prisma client could have run it', async () => {
      const subject = service();
      const client = () => ({
        $queryRawUnsafe: async () => [],
        _engineConfig: { activeProvider: 'sqlite' },
      });
      subject.registerPrismaClient(client());
      subject.registerPrismaClient(client());

      const error = await refusal(
        subject.explain(entry({ source: 'prisma', connection: undefined, query: 'SELECT 1' })),
      );
      expect(error).toMatchObject({ kind: 'refused', reason: 'several-prisma-clients' });
    });

    it.each(['mssql', 'oracle', 'cockroachdb', 'mongodb'])(
      'a database it cannot plan for: %s',
      async (type) => {
        const subject = service();
        subject.registerDataSource('default', dataSource(type).source);

        const error = await refusal(subject.explain(entry({})));
        expect(error).toMatchObject({ kind: 'refused', reason: 'unsupported-database' });
      },
    );

    it('a MongoDB command, which has no SQL plan, whatever DataSource shares its name', async () => {
      const pg = dataSource('postgres');
      const subject = service();
      subject.registerDataSource('shop', pg.source);

      const error = await refusal(
        subject.explain(entry({ source: 'mongodb', connection: 'shop', query: 'users.find' })),
      );

      expect(error).toMatchObject({ kind: 'refused', reason: 'unsupported-database' });
      expect(error.message).toContain('MongoDB');
      expect(pg.sent).toEqual([]);
    });

    it('a Postgres DataSource whose query runner gives no driver client to send it on', async () => {
      const pg = dataSource('postgres');
      const subject = service();
      subject.registerDataSource('default', {
        ...pg.source,
        createQueryRunner: () => ({
          ...pg.source.createQueryRunner(),
          connect: async () => undefined,
        }),
      });

      const error = await refusal(subject.explain(entry({})));
      expect(error).toMatchObject({ kind: 'refused', reason: 'unsupported-database' });
      expect(pg.sent.some(({ sql }) => sql.startsWith('EXPLAIN'))).toBe(false);
    });

    it.each([{ multipleStatements: true }, { extra: { multipleStatements: true } }])(
      'a MySQL DataSource that runs several statements in one call: %o',
      async (options) => {
        const mysql = dataSource('mysql', () => [], options);
        const subject = service();
        subject.registerDataSource('default', mysql.source);

        const error = await refusal(
          subject.explain(entry({ query: 'SELECT * FROM t WHERE a = ?', parameters: [1] })),
        );
        expect(error).toMatchObject({ kind: 'refused', reason: 'several-statements-allowed' });
        expect(mysql.sent).toEqual([]);
      },
    );

    it('a Prisma Postgres query with no parameters on the client engine, which Prisma sends unprepared', async () => {
      const subject = service();
      subject.registerPrismaClient({
        _engineConfig: { activeProvider: 'postgresql', compilerWasm: {} },
        $queryRawUnsafe: async () => [],
        $transaction: async () => [],
      } as never);

      const error = await refusal(
        subject.explain(
          entry({ source: 'prisma', connection: undefined, query: 'SELECT 1', parameters: [] }),
        ),
      );
      expect(error).toMatchObject({ kind: 'refused', reason: 'unprepared-statement' });
    });

    it('parameters that do not match the placeholders', async () => {
      const subject = service();
      subject.registerDataSource('default', dataSource('mysql').source);

      const error = await refusal(
        subject.explain(entry({ query: 'SELECT * FROM t WHERE a = ? AND b = ?', parameters: [1] })),
      );
      expect(error).toMatchObject({ kind: 'refused', reason: 'parameters-mismatch' });
    });

    it('a parameter recorded as an object, which cannot be sent back as it was', async () => {
      const subject = service();
      subject.registerDataSource('default', dataSource('mysql').source);

      const error = await refusal(
        subject.explain(
          entry({
            query: 'SELECT * FROM t WHERE a = ?',
            parameters: [{ type: 'Buffer', data: [1] }],
          }),
        ),
      );
      expect(error).toMatchObject({ kind: 'refused', reason: 'unreadable-parameters' });
    });
  });

  describe('masked parameters', () => {
    it('are said to be masked, rather than guessed at, where there is no generic plan', async () => {
      const mysql = dataSource('mysql');
      const subject = service();
      subject.registerDataSource('default', mysql.source);

      const error = await refusal(
        subject.explain(
          entry({ query: 'SELECT * FROM t WHERE token = ?', parameters: ['***REDACTED***'] }),
        ),
      );

      expect(error).toMatchObject({ kind: 'refused', reason: 'masked-parameters' });
      expect(error.message).toContain('parameter 1');
      expect(mysql.sent).toEqual([]);
    });

    it('are planned generically on Postgres 12 and later, prepared, with no value sent', async () => {
      const pg = dataSource('postgres', (sql) =>
        sql.startsWith('SHOW')
          ? [{ server_version_num: '170004' }]
          : sql.startsWith('EXPLAIN')
            ? [{ 'QUERY PLAN': PG_PLAN }]
            : [],
      );
      const subject = service();
      subject.registerDataSource('default', pg.source);

      const result = await subject.explain(
        entry({ query: 'SELECT * FROM t WHERE token = $1', parameters: ['***REDACTED***'] }),
      );

      expect(result.generic).toBe(true);
      expect(result.note).toContain('parameter 1');
      // GENERIC_PLAN cannot be sent prepared, so the statement is prepared
      // and its EXECUTE planned the way Postgres plans it without values.
      expect(pg.sent.map(({ sql, mode }) => (mode ? `${sql} [${mode}]` : sql))).toEqual([
        'BEGIN TRANSACTION READ ONLY',
        'SET LOCAL statement_timeout = 5000',
        'SHOW server_version_num',
        'SET LOCAL plan_cache_mode = force_generic_plan',
        expect.stringMatching(
          /^PREPARE nestlens_explain_\d+ AS SELECT \* FROM t WHERE token = \$1 \[extended\]$/,
        ),
        expect.stringMatching(
          /^EXPLAIN \(FORMAT JSON\) EXECUTE nestlens_explain_\d+\(NULL\) \[extended\]$/,
        ),
        expect.stringMatching(/^DEALLOCATE nestlens_explain_\d+$/),
        'ROLLBACK',
      ]);
    });

    it('are refused on Postgres 11 and earlier, which has no plan_cache_mode', async () => {
      const pg = dataSource('postgres', (sql) =>
        sql.startsWith('SHOW') ? [{ server_version_num: '110022' }] : [],
      );
      const subject = service();
      subject.registerDataSource('default', pg.source);

      const error = await refusal(
        subject.explain(
          entry({ query: 'SELECT * FROM t WHERE token = $1', parameters: ['***REDACTED***'] }),
        ),
      );

      expect(error).toMatchObject({ kind: 'refused', reason: 'masked-parameters' });
      expect(pg.sent.some(({ sql }) => sql.startsWith('EXPLAIN'))).toBe(false);
    });

    it('include a value with a masked field inside it', async () => {
      const subject = service();
      subject.registerDataSource('default', dataSource('mysql').source);

      const error = await refusal(
        subject.explain(
          entry({
            query: 'SELECT * FROM t WHERE a = ?',
            parameters: ['{"password":"***REDACTED***"}'],
          }),
        ),
      );
      expect(error).toMatchObject({ reason: 'masked-parameters' });
    });
  });

  describe('what each database is sent', () => {
    it('Postgres: a read-only transaction with a statement timeout, rolled back, the runner released', async () => {
      const pg = dataSource('postgres', (sql) =>
        sql.startsWith('EXPLAIN') ? [{ 'QUERY PLAN': PG_PLAN }] : [],
      );
      const subject = service();
      subject.registerDataSource('default', pg.source);

      const result = await subject.explain(entry({}));

      expect(pg.sent).toEqual([
        { sql: 'BEGIN TRANSACTION READ ONLY', parameters: undefined },
        { sql: 'SET LOCAL statement_timeout = 5000', parameters: undefined },
        // On the driver's own client, in the extended protocol, so Postgres
        // refuses a second statement whatever the reading above missed.
        {
          sql: 'EXPLAIN (FORMAT JSON) SELECT * FROM "user" WHERE "id" = $1',
          parameters: [1],
          mode: 'extended',
        },
        { sql: 'ROLLBACK', parameters: undefined },
      ]);
      expect(pg.released).toHaveBeenCalledTimes(1);
      expect(result).toMatchObject({
        database: 'postgres',
        format: 'json',
        generic: false,
        truncated: false,
      });
      expect(JSON.parse(result.plan)).toEqual(PG_PLAN);
    });

    it('MySQL and MariaDB: a read-only transaction, the JSON plan, rolled back', async () => {
      for (const type of ['mysql', 'mariadb']) {
        const mysql = dataSource(type, (sql) =>
          sql.startsWith('EXPLAIN') ? [{ EXPLAIN: '{"query_block":{"select_id":1}}' }] : [],
        );
        const subject = service();
        subject.registerDataSource('default', mysql.source);

        const result = await subject.explain(
          entry({ query: 'SELECT * FROM `user` WHERE `id` = ?', parameters: [1] }),
        );

        expect(mysql.sent.map(({ sql }) => sql)).toEqual([
          'START TRANSACTION READ ONLY',
          'EXPLAIN FORMAT=JSON SELECT * FROM `user` WHERE `id` = ?',
          'ROLLBACK',
        ]);
        expect(mysql.released).toHaveBeenCalledTimes(1);
        expect(JSON.parse(result.plan)).toEqual({ query_block: { select_id: 1 } });
      }
    });

    it('SQLite: EXPLAIN QUERY PLAN, as the tree the sqlite3 shell prints', async () => {
      const sqlite = dataSource('better-sqlite3', () => [
        { id: 2, parent: 0, notused: 0, detail: 'SCAN orders' },
        { id: 5, parent: 0, notused: 0, detail: 'SEARCH user USING INTEGER PRIMARY KEY (rowid=?)' },
        { id: 9, parent: 5, notused: 0, detail: 'USE TEMP B-TREE FOR ORDER BY' },
      ]);
      const subject = service();
      subject.registerDataSource('default', sqlite.source);

      const result = await subject.explain(
        entry({
          query: 'SELECT * FROM orders JOIN user ON user.id = orders.userId WHERE orders.id = ?',
          parameters: [3],
        }),
      );

      expect(sqlite.sent).toEqual([
        {
          sql: 'EXPLAIN QUERY PLAN SELECT * FROM orders JOIN user ON user.id = orders.userId WHERE orders.id = ?',
          parameters: [3],
        },
      ]);
      expect(result.format).toBe('text');
      expect(result.plan).toBe(
        [
          'QUERY PLAN',
          '|--SCAN orders',
          '`--SEARCH user USING INTEGER PRIMARY KEY (rowid=?)',
          '   `--USE TEMP B-TREE FOR ORDER BY',
        ].join('\n'),
      );
    });

    it('Prisma on Postgres: a read-only interactive transaction with a statement timeout', async () => {
      const sent: string[] = [];
      const tx = {
        $executeRawUnsafe: async (sql: string) => void sent.push(sql),
        $queryRawUnsafe: async (sql: string, ...values: unknown[]) => {
          sent.push(`${sql} ${JSON.stringify(values)}`);
          return [{ 'QUERY PLAN': PG_PLAN }];
        },
      };
      const client = {
        _engineConfig: { activeProvider: 'postgresql' },
        $queryRawUnsafe: async (sql: string) =>
          sql.startsWith('SHOW') ? [{ server_version_num: '170004' }] : [],
        $transaction: async (work: (t: typeof tx) => Promise<unknown>, options: unknown) => {
          sent.push(`transaction ${JSON.stringify(options)}`);
          return work(tx);
        },
      };
      const subject = service();
      subject.registerPrismaClient(client);

      const result = await subject.explain(
        entry({
          source: 'prisma',
          connection: undefined,
          query: 'SELECT "public"."User"."id" FROM "public"."User" WHERE "id" = $1 LIMIT $2',
          parameters: [1, 1],
        }),
      );

      expect(sent).toEqual([
        'transaction {"maxWait":5000,"timeout":5000}',
        'SET TRANSACTION READ ONLY',
        'SET LOCAL statement_timeout = 5000',
        'EXPLAIN (FORMAT JSON) SELECT "public"."User"."id" FROM "public"."User" WHERE "id" = $1 LIMIT $2 [1,1]',
      ]);
      expect(JSON.parse(result.plan)).toEqual(PG_PLAN);
    });
  });

  describe('bounds', () => {
    it('gives up after the time limit, and releases the runner once the database answers', async () => {
      vi.useFakeTimers();
      let answer: (rows: unknown) => void = () => undefined;
      const pg = dataSource('postgres', (sql) =>
        sql.startsWith('EXPLAIN') ? new Promise((resolve) => (answer = resolve)) : [],
      );
      const subject = service();
      subject.registerDataSource('default', pg.source);

      const pending = refusal(subject.explain(entry({})));
      await vi.advanceTimersByTimeAsync(5_001);
      const error = await pending;

      expect(error).toMatchObject({ kind: 'failed' });
      expect(error.message).toContain('5000 ms');
      expect(pg.released).not.toHaveBeenCalled();

      answer([]);
      await vi.advanceTimersByTimeAsync(0);
      expect(pg.released).toHaveBeenCalledTimes(1);
    });

    it('plans at most two at once, and refuses a third as busy', async () => {
      const answers: ((rows: unknown) => void)[] = [];
      const pg = dataSource('postgres', (sql) =>
        sql.startsWith('EXPLAIN')
          ? new Promise((resolve) => answers.push(() => resolve([{ 'QUERY PLAN': PG_PLAN }])))
          : [],
      );
      const subject = service();
      subject.registerDataSource('default', pg.source);

      const first = subject.explain(entry({}));
      const second = subject.explain(entry({}));
      const third = await refusal(subject.explain(entry({})));
      expect(third).toMatchObject({ kind: 'busy' });

      await vi.waitFor(() => expect(answers).toHaveLength(2));
      answers.forEach((answer) => answer(undefined));
      await Promise.all([first, second]);

      const fourth = subject.explain(entry({}));
      await vi.waitFor(() => expect(answers).toHaveLength(3));
      answers[2]!(undefined);
      await expect(fourth).resolves.toMatchObject({ database: 'postgres' });
    });

    it('cuts a very large plan, and says so', async () => {
      const huge = [{ Plan: { 'Node Type': 'Seq Scan', Filter: 'x'.repeat(300_000) } }];
      const pg = dataSource('postgres', (sql) =>
        sql.startsWith('EXPLAIN') ? [{ 'QUERY PLAN': huge }] : [],
      );
      const subject = service();
      subject.registerDataSource('default', pg.source);

      const result = await subject.explain(entry({}));

      expect(result.truncated).toBe(true);
      expect(result.plan.length).toBeLessThanOrEqual(100_100);
    });

    it("returns the database's refusal as one line, and nothing of the connection", async () => {
      const pg = dataSource('postgres', (sql) => {
        if (sql.startsWith('EXPLAIN')) {
          throw Object.assign(
            new Error('relation "user" does not exist\n    at Parser.parseErrorMessage'),
            {
              connectionString: 'postgres://app:hunter2@db/app',
            },
          );
        }
        return [];
      });
      const subject = service();
      subject.registerDataSource('default', pg.source);

      const error = await refusal(subject.explain(entry({})));

      expect(error).toMatchObject({ kind: 'failed' });
      expect(error.message).toBe('The database could not plan it: relation "user" does not exist');
      expect(JSON.stringify(error)).not.toContain('hunter2');
      expect(pg.sent.at(-1)?.sql).toBe('ROLLBACK');
      expect(pg.released).toHaveBeenCalledTimes(1);
    });
  });

  it('forgets a DataSource it was told to', async () => {
    const subject = service();
    const unregister = subject.registerDataSource('default', dataSource('postgres').source);
    unregister();

    const error = await refusal(subject.explain(entry({})));
    expect(error).toMatchObject({ reason: 'unknown-connection' });
  });
});
