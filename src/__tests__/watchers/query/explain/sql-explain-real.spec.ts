/**
 * Plans from the real databases, for statements the query watcher recorded.
 *
 * Each case records a query through the watcher, as an application would,
 * and asks for its plan through the explain service on the connection that
 * ran it. Runs where the databases are named, and skips otherwise:
 *
 * - `NESTLENS_PRISMA_DIRS`: generated Prisma installs (see
 *   `support/prisma-installs.ts`), SQLite or Postgres.
 * - `NESTLENS_SQL_DRIVERS`: a directory with `pg` and `mysql2` installed,
 *   handed to TypeORM as its driver.
 * - `NESTLENS_POSTGRES_URLS`: Postgres databases, `,`-separated — one before
 *   16 and one from 16 on shows both answers to a masked parameter.
 * - `NESTLENS_MYSQL_URLS`: MySQL and MariaDB databases, `,`-separated, each
 *   as `mysql=<url>` or `mariadb=<url>`, the TypeORM type to use.
 *
 * Following AAA (Arrange-Act-Assert).
 */
import { describe, it, expect, afterEach } from 'vitest';
import { createRequire } from 'module';
import { join } from 'path';
import { DiscoveryModule } from '@nestjs/core';
import { Test, TestingModule } from '@nestjs/testing';
import { Column, DataSource, Entity, PrimaryGeneratedColumn } from 'typeorm';
import { CollectorService } from '../../../../core/collector.service';
import { DataMaskerService } from '../../../../core/data-masker.service';
import { NESTLENS_CONFIG, NestLensConfig } from '../../../../nestlens.config';
import { QueryWatcher } from '../../../../watchers/query/query.watcher';
import { QueryExplainService } from '../../../../watchers/query/explain/query-explain.service';
import { prismaInstalls } from '../../../support/prisma-installs';
import type { QueryEntry } from '../../../../types';

interface PrismaLike {
  user: { findUnique(args: unknown): Promise<unknown>; findMany(args?: unknown): Promise<unknown> };
  $disconnect(): Promise<void>;
}

@Entity({ name: 'explain_book' })
class ExplainBook {
  @PrimaryGeneratedColumn()
  id!: number;

  @Column({ type: 'varchar', length: 100 })
  title!: string;
}

const CONFIG: NestLensConfig = { watchers: { query: { explain: true } } };

let moduleRef: TestingModule | undefined;
const cleanups: (() => Promise<unknown>)[] = [];

afterEach(async () => {
  await moduleRef?.close();
  moduleRef = undefined;
  for (const cleanup of cleanups.splice(0)) await cleanup();
});

/** The watcher on a real connection, keeping what it records as entries. */
const boot = async (connection: unknown) => {
  const recorded: QueryEntry[] = [];
  moduleRef = await Test.createTestingModule({
    imports: [DiscoveryModule],
    providers: [
      QueryWatcher,
      QueryExplainService,
      { provide: DataMaskerService, useValue: new DataMaskerService() },
      { provide: 'CONNECTION', useValue: connection },
      { provide: NESTLENS_CONFIG, useValue: CONFIG },
      {
        provide: CollectorService,
        useValue: {
          collect: async (type: 'query', payload: QueryEntry['payload']) =>
            void recorded.push({ id: recorded.length + 1, type, payload }),
        },
      },
    ],
  }).compile();
  moduleRef.get(QueryWatcher).onApplicationBootstrap();
  const explainer = moduleRef.get(QueryExplainService);
  // Every plan is asked for here, and none of its statements may be recorded
  // as the application's: what was recorded is the same after as before.
  const explain = {
    explain: async (entry: QueryEntry) => {
      const before = recorded.length;
      try {
        return await explainer.explain(entry);
      } finally {
        await new Promise((resolve) => setTimeout(resolve, 30));
        const own = recorded.slice(before).map((recordedEntry) => recordedEntry.payload.query);
        expect(own, 'statements recorded while planning').toEqual([]);
      }
    },
  };
  const settle = () => new Promise((resolve) => setTimeout(resolve, 30));
  const last = (pattern: RegExp): QueryEntry => {
    const found = [...recorded].reverse().find((entry) => pattern.test(entry.payload.query));
    if (!found) throw new Error(`nothing recorded matching ${pattern}`);
    return found;
  };
  return { explain, settle, last };
};

const masked = (entry: QueryEntry): QueryEntry => ({
  ...entry,
  payload: {
    ...entry.payload,
    parameters: (entry.payload.parameters ?? []).map(() => '***REDACTED***'),
  },
});

const refusal = (work: Promise<unknown>) =>
  work.then(
    () => undefined,
    (error: unknown) => error,
  );

// ---------------------------------------------------------------------------
// Prisma

const sqliteInstalls = prismaInstalls<PrismaLike>('sqlite');
const postgresInstalls = prismaInstalls<PrismaLike>('postgresql');

describe.skipIf(sqliteInstalls.length + postgresInstalls.length > 0)(
  'plans through the real Prisma',
  () => {
    it.skip('needs NESTLENS_PRISMA_DIRS', () => undefined);
  },
);

describe.runIf(sqliteInstalls.length > 0).each(sqliteInstalls)('on Prisma $label', ({ make }) => {
  it('plans a recorded lookup, through the client Nest holds', async () => {
    const client = make();
    cleanups.push(() => client.$disconnect());
    const { explain, settle, last } = await boot(client);

    await client.user.findUnique({ where: { email: 'a@example.com' } });
    await settle();
    const result = await explain.explain(last(/FROM .*User/));

    expect(result).toMatchObject({ database: 'sqlite', format: 'text', generic: false });
    expect(result.plan).toMatch(/^QUERY PLAN\n`--SEARCH (main\.)?User USING INDEX/);
  });

  it('refuses a masked parameter, which SQLite cannot plan without', async () => {
    const client = make();
    cleanups.push(() => client.$disconnect());
    const { explain, settle, last } = await boot(client);

    await client.user.findUnique({ where: { email: 'a@example.com' } });
    await settle();

    expect(await refusal(explain.explain(masked(last(/FROM .*User/))))).toMatchObject({
      reason: 'masked-parameters',
    });
  });
});

describe.runIf(postgresInstalls.length > 0).each(postgresInstalls)(
  'on Prisma $label',
  ({ make }) => {
    it('plans a recorded lookup as JSON, in a read-only transaction', async () => {
      const client = make();
      cleanups.push(() => client.$disconnect());
      const { explain, settle, last } = await boot(client);

      await client.user.findUnique({ where: { email: 'a@example.com' } });
      await settle();
      const result = await explain.explain(last(/FROM .*User/));

      expect(result).toMatchObject({ database: 'postgres', format: 'json', generic: false });
      expect(JSON.stringify(JSON.parse(result.plan)[0].Plan)).toMatch(/Index Scan|Seq Scan/);
    });
  },
);

// ---------------------------------------------------------------------------
// TypeORM on Postgres and MySQL

const drivers = process.env.NESTLENS_SQL_DRIVERS;
const loadDriver = (name: string): unknown =>
  createRequire(join(drivers ?? '.', 'package.json'))(name);

const postgresUrls = drivers
  ? (process.env.NESTLENS_POSTGRES_URLS ?? '').split(',').filter(Boolean)
  : [];
const mysqlUrls = (drivers ? (process.env.NESTLENS_MYSQL_URLS ?? '').split(',') : [])
  .filter(Boolean)
  .map((pair) => {
    const separator = pair.indexOf('=');
    return [pair.slice(0, separator), pair.slice(separator + 1)] as const;
  });

describe.skipIf(postgresUrls.length + mysqlUrls.length > 0)(
  'plans through TypeORM on a real server',
  () => {
    it.skip('needs NESTLENS_SQL_DRIVERS and NESTLENS_POSTGRES_URLS or NESTLENS_MYSQL_URLS', () =>
      undefined);
  },
);

const typeorm = async (options: Record<string, unknown>): Promise<DataSource> => {
  const dataSource = new DataSource({
    ...options,
    entities: [ExplainBook],
    synchronize: true,
  } as never);
  await dataSource.initialize();
  cleanups.push(() => dataSource.destroy());
  await dataSource.getRepository(ExplainBook).save([{ title: 'a' }, { title: 'b' }]);
  return dataSource;
};

describe.runIf(postgresUrls.length > 0).each(postgresUrls)('on Postgres %s', (url) => {
  const postgres = () => typeorm({ type: 'postgres', url, driver: loadDriver('pg') });

  it('plans a recorded SELECT as JSON, and leaves the pooled connection as it found it', async () => {
    const dataSource = await postgres();
    const { explain, settle, last } = await boot(dataSource);

    await dataSource.getRepository(ExplainBook).findOneBy({ title: 'a' });
    await settle();
    const result = await explain.explain(last(/^SELECT .*explain_book/));

    expect(result).toMatchObject({ database: 'postgres', format: 'json', generic: false });
    expect(JSON.parse(result.plan)[0].Plan).toBeDefined();

    const [{ statement_timeout: timeout }] = (await dataSource.query('SHOW statement_timeout')) as {
      statement_timeout: string;
    }[];
    const [{ transaction_read_only: readOnly }] = (await dataSource.query(
      'SHOW transaction_read_only',
    )) as { transaction_read_only: string }[];
    expect({ timeout, readOnly }).toEqual({ timeout: '0', readOnly: 'off' });
  });

  it('plans a masked parameter generically, and leaves no prepared statement behind', async () => {
    const dataSource = await postgres();
    const { explain, settle, last } = await boot(dataSource);

    await dataSource.getRepository(ExplainBook).findOneBy({ title: 'a' });
    await settle();
    const result = await explain.explain(masked(last(/^SELECT .*explain_book/)));

    // Postgres 12 and later: the generic plan, through PREPARE and
    // plan_cache_mode, on 14 as on 17.
    expect(result.generic).toBe(true);
    expect(result.note).toContain('masked');
    expect(JSON.stringify(JSON.parse(result.plan)[0].Plan)).toContain('explain_book');

    const prepared = (await dataSource.query(
      "SELECT count(*)::int AS n FROM pg_prepared_statements WHERE name LIKE 'nestlens_explain_%'",
    )) as { n: number }[];
    expect(prepared[0]?.n).toBe(0);
  });

  it("returns the database's refusal when the statement no longer plans", async () => {
    const dataSource = await postgres();
    const { explain, settle, last } = await boot(dataSource);

    await dataSource.getRepository(ExplainBook).findOneBy({ title: 'a' });
    await settle();
    const entry = last(/^SELECT .*explain_book/);
    const gone: QueryEntry = {
      ...entry,
      payload: {
        ...entry.payload,
        query: entry.payload.query.replace(/"explain_book"/g, '"no_such_table"'),
      },
    };

    // In the server's own language: this one's messages may not be English.
    const error = (await refusal(explain.explain(gone))) as Error & { kind: string };
    expect(error.kind).toBe('failed');
    expect(error.message).toMatch(/^The database could not plan it: .*no_such_table/);
  });
});

describe.runIf(mysqlUrls.length > 0).each(mysqlUrls)('on %s', (type, url) => {
  it('plans a recorded SELECT as JSON, and refuses a masked parameter', async () => {
    const dataSource = await typeorm({
      type,
      url,
      driver: loadDriver('mysql2'),
      connectorPackage: 'mysql2',
    });
    const { explain, settle, last } = await boot(dataSource);

    await dataSource.getRepository(ExplainBook).findOneBy({ title: 'a' });
    await settle();
    const entry = last(/^SELECT .*explain_book/);
    const result = await explain.explain(entry);

    expect(result).toMatchObject({ database: type, format: 'json', generic: false });
    expect(JSON.parse(result.plan).query_block).toBeDefined();
    expect(await refusal(explain.explain(masked(entry)))).toMatchObject({
      reason: 'masked-parameters',
    });
  });
});
