/**
 * The second line of defence: Postgres itself refuses a second statement.
 *
 * Measured on Postgres 17 before this was fixed: the statement check read
 * `SELECT 1 AS x$a$; COMMIT; DELETE FROM victims; SELECT 1 AS y$a$` as one
 * SELECT, TypeORM sent it without parameters in the simple protocol, which
 * runs every statement, and the DELETE ran after COMMIT ended the read-only
 * transaction. The check is fixed; this makes the check's verdict not matter.
 * It is told to accept anything here, and the plan is still sent in the
 * extended protocol — through TypeORM's driver client, and through Prisma
 * with parameters, or not at all — so Postgres answers "cannot insert
 * multiple commands into a prepared statement" and no row goes.
 *
 * Runs where `NESTLENS_SQL_DRIVERS` and `NESTLENS_POSTGRES_URLS`, or Postgres
 * installs in `NESTLENS_PRISMA_DIRS`, name them.
 */
import { describe, it, expect, afterEach, vi } from 'vitest';
import { createRequire } from 'module';
import { join } from 'path';
import { DataSource } from 'typeorm';
import { NestLensConfig } from '../../../../nestlens.config';
import { DataMaskerService } from '../../../../core/data-masker.service';
import { QueryExplainService } from '../../../../watchers/query/explain/query-explain.service';
import { prismaInstalls } from '../../../support/prisma-installs';
import type { QueryEntry } from '../../../../types';

vi.mock('../../../../watchers/query/explain/explainable-statement', () => ({
  explainableStatement: (sql: string) => ({
    ok: true,
    statement: sql,
    placeholders: {
      style: sql.includes('$1') ? 'numbered' : 'none',
      count: sql.includes('$1') ? 1 : 0,
    },
  }),
}));

const CONFIG: NestLensConfig = { watchers: { query: { explain: true } } };

const drivers = process.env.NESTLENS_SQL_DRIVERS;
const postgresUrls = drivers
  ? (process.env.NESTLENS_POSTGRES_URLS ?? '').split(',').filter(Boolean)
  : [];

interface PrismaLike {
  $executeRawUnsafe(sql: string): Promise<unknown>;
  $queryRawUnsafe(sql: string, ...values: unknown[]): Promise<unknown>;
  $disconnect(): Promise<void>;
}
const prismaPostgres = prismaInstalls<PrismaLike>('postgresql');

const cleanups: (() => Promise<unknown>)[] = [];
afterEach(async () => {
  for (const cleanup of cleanups.splice(0)) await cleanup();
});

const entry = (query: string, parameters: unknown[], source = 'typeorm'): QueryEntry => ({
  id: 1,
  type: 'query',
  payload: { query, parameters, duration: 1, slow: false, source, connection: 'default' },
});

const refusal = (work: Promise<unknown>) =>
  work.then(
    () => 'planned',
    (error: unknown) => error as Error & { kind?: string; reason?: string },
  );

const SMUGGLED = 'SELECT 1 AS x$a$; COMMIT; DELETE FROM explain_victims; SELECT 1 AS y$a$';

describe.skipIf(postgresUrls.length + prismaPostgres.length > 0)(
  'Postgres refusing a second statement',
  () => {
    it.skip('needs NESTLENS_SQL_DRIVERS and NESTLENS_POSTGRES_URLS, or NESTLENS_PRISMA_DIRS', () =>
      undefined);
  },
);

describe.runIf(postgresUrls.length > 0).each(postgresUrls)('through TypeORM on %s', (url) => {
  it('sends the plan prepared, so the smuggled DELETE errors and no row goes', async () => {
    const driver = createRequire(join(drivers!, 'package.json'))('pg');
    const dataSource = new DataSource({ type: 'postgres', url, driver } as never);
    await dataSource.initialize();
    cleanups.push(() => dataSource.destroy());
    await dataSource.query('DROP TABLE IF EXISTS explain_victims');
    await dataSource.query('CREATE TABLE explain_victims (id int)');
    await dataSource.query('INSERT INTO explain_victims VALUES (1), (2), (3)');
    cleanups.unshift(() => dataSource.query('DROP TABLE IF EXISTS explain_victims'));

    const explain = new QueryExplainService(CONFIG, new DataMaskerService());
    explain.registerDataSource('default', dataSource as never);

    const answer = await refusal(explain.explain(entry(SMUGGLED, [])));

    expect(answer).not.toBe('planned');
    expect((answer as Error).message).toMatch(/multiple commands|prepared statement/i);
    const [{ n }] = (await dataSource.query('SELECT count(*)::int AS n FROM explain_victims')) as {
      n: number;
    }[];
    expect(n).toBe(3);
  });
});

describe.runIf(prismaPostgres.length > 0).each(prismaPostgres)(
  'through Prisma $label',
  ({ make, engine }) => {
    it('refuses or prepares, so no row goes', async () => {
      const client = make();
      cleanups.push(() => client.$disconnect());
      await client.$executeRawUnsafe('DROP TABLE IF EXISTS explain_victims');
      await client.$executeRawUnsafe('CREATE TABLE explain_victims (id int)');
      await client.$executeRawUnsafe('INSERT INTO explain_victims VALUES (1), (2), (3)');
      cleanups.unshift(() => client.$executeRawUnsafe('DROP TABLE IF EXISTS explain_victims'));

      const explain = new QueryExplainService(CONFIG, new DataMaskerService());
      explain.registerPrismaClient(client as never);

      // Without parameters: the client engine would send it unprepared, so it
      // is refused; the Rust engine prepares it, and Postgres refuses it.
      const bare = await refusal(explain.explain(entry(SMUGGLED, [], 'prisma')));
      expect(bare).not.toBe('planned');
      if (engine === 'client engine') {
        expect(bare).toMatchObject({ reason: 'unprepared-statement' });
      }

      // With a parameter it is prepared on both engines.
      const withValue = await refusal(
        explain.explain(
          entry('SELECT $1::int AS x; COMMIT; DELETE FROM explain_victims', [1], 'prisma'),
        ),
      );
      expect(withValue).not.toBe('planned');

      const [{ n }] = (await client.$queryRawUnsafe(
        'SELECT count(*)::int AS n FROM explain_victims',
      )) as { n: number }[];
      expect(n).toBe(3);
    });
  },
);
