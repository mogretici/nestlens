/**
 * What a query entry keeps of its values, on the statements and the errors
 * real drivers produce.
 *
 * - With parameters recorded, a value bound to a column a masking term covers
 *   is masked, read off the SQL TypeORM and Prisma actually send.
 * - Without them, the statement's inlined literals are replaced and a failure
 *   keeps no value it quotes — on Postgres's, MySQL's and Prisma's real texts.
 *
 * Runs where `NESTLENS_SQL_DRIVERS` with `NESTLENS_POSTGRES_URLS` or
 * `NESTLENS_MYSQL_URLS`, or `NESTLENS_PRISMA_DIRS`, name something (see
 * `scripts/setup-real-drivers.sh`), and skips otherwise.
 */
import { describe, it, expect, afterEach } from 'vitest';
import { createRequire } from 'module';
import { join } from 'path';
import { DiscoveryModule, DiscoveryService } from '@nestjs/core';
import { Test, TestingModule } from '@nestjs/testing';
import { Column, DataSource, Entity, In, PrimaryGeneratedColumn } from 'typeorm';
import { CollectorService } from '../../../core/collector.service';
import { NESTLENS_CONFIG, NestLensConfig } from '../../../nestlens.config';
import { QueryWatcher } from '../../../watchers/query/query.watcher';
import { redactErrorValues } from '../../../watchers/query/error-values';
import { prismaInstalls } from '../../support/prisma-installs';
import type { QueryEntry } from '../../../types';

const R = '***REDACTED***';
const EMAIL = 'ada@example.com';
const HASH = '$2b$10$realdriverhashvalue';

@Entity({ name: 'values_account' })
class ValuesAccount {
  @PrimaryGeneratedColumn()
  id!: number;

  @Column({ type: 'varchar', length: 100, unique: true })
  email!: string;

  @Column({ type: 'varchar', length: 100 })
  passwordHash!: string;

  @Column({ type: 'varchar', length: 100 })
  displayName!: string;

  @Column({ type: 'int', default: 0 })
  age!: number;
}

let moduleRef: TestingModule | undefined;
const cleanups: (() => Promise<unknown>)[] = [];

afterEach(async () => {
  await moduleRef?.close();
  moduleRef = undefined;
  for (const cleanup of cleanups.splice(0)) await cleanup();
});

const settle = (): Promise<unknown> => new Promise((resolve) => setTimeout(resolve, 30));

/** The watcher on a real connection, keeping what it records. */
const watch = async (
  connection: unknown,
  query: NestLensConfig['watchers'] extends infer W
    ? W extends { query?: infer Q }
      ? Q
      : never
    : never,
  security?: NestLensConfig['security'],
): Promise<QueryEntry['payload'][]> => {
  const recorded: QueryEntry['payload'][] = [];
  moduleRef = await Test.createTestingModule({
    imports: [DiscoveryModule],
    providers: [
      QueryWatcher,
      { provide: 'CONNECTION', useValue: connection },
      { provide: NESTLENS_CONFIG, useValue: { security, watchers: { query } } },
      {
        provide: CollectorService,
        useValue: {
          collect: async (_t: string, p: QueryEntry['payload']) => void recorded.push(p),
        },
      },
    ],
  }).compile();
  moduleRef.get(QueryWatcher).onApplicationBootstrap();
  return recorded;
};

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
  .map((pair) => [pair.slice(0, pair.indexOf('=')), pair.slice(pair.indexOf('=') + 1)] as const);

const servers: [string, () => Record<string, unknown>][] = [
  ...postgresUrls.map(
    (url) =>
      [`postgres ${url}`, () => ({ type: 'postgres', url, driver: loadDriver('pg') })] as [
        string,
        () => Record<string, unknown>,
      ],
  ),
  ...mysqlUrls.map(
    ([type, url]) =>
      [
        `${type} ${url}`,
        () => ({ type, url, driver: loadDriver('mysql2'), connectorPackage: 'mysql2' }),
      ] as [string, () => Record<string, unknown>],
  ),
];

describe.skipIf(servers.length > 0)('query values through TypeORM on a real server', () => {
  it.skip('needs NESTLENS_SQL_DRIVERS and NESTLENS_POSTGRES_URLS or NESTLENS_MYSQL_URLS', () =>
    undefined);
});

const typeorm = async (options: Record<string, unknown>): Promise<DataSource> => {
  const dataSource = new DataSource({
    ...options,
    entities: [ValuesAccount],
    synchronize: true,
    dropSchema: true,
  } as never);
  await dataSource.initialize();
  cleanups.push(() => dataSource.destroy());
  return dataSource;
};

describe.runIf(servers.length > 0).each(servers)('on %s', (_label, options) => {
  it('masks the values bound to a sensitive column, in the SQL TypeORM sends', async () => {
    const dataSource = await typeorm(options());
    const recorded = await watch(dataSource, { captureParameters: true });
    const accounts = dataSource.getRepository(ValuesAccount);

    const saved = await accounts.save({ email: EMAIL, passwordHash: HASH, displayName: 'Ada' });
    await accounts.findOneBy({ passwordHash: HASH });
    await accounts.update({ id: saved.id }, { passwordHash: `${HASH}2`, displayName: 'Ada L' });
    await accounts.findBy({ email: In([EMAIL, 'grace@example.com']) });
    await settle();

    const withValues = recorded.filter((entry) => (entry.parameters ?? []).length > 0);
    expect(withValues.length).toBeGreaterThanOrEqual(4);
    expect(JSON.stringify(recorded)).not.toContain(HASH);
    expect(withValues.some((entry) => entry.parameters?.includes('Ada L'))).toBe(true);
    expect(withValues.some((entry) => entry.parameters?.includes(EMAIL))).toBe(true);
  });

  it('keeps no value in a statement or an error where parameters are not recorded', async () => {
    const dataSource = await typeorm(options());
    const accounts = dataSource.getRepository(ValuesAccount);
    await accounts.save({ email: EMAIL, passwordHash: HASH, displayName: 'Ada' });
    const recorded = await watch(dataSource, { captureParameters: false });

    await expect(
      accounts.insert({ email: EMAIL, passwordHash: 'x', displayName: 'Again' }),
    ).rejects.toThrow();
    await expect(
      dataSource.query(`UPDATE values_account SET age = 'forty-two' WHERE email = '${EMAIL}'`),
    ).rejects.toThrow();
    await dataSource.query(`SELECT * FROM values_account WHERE email = '${EMAIL}' AND age > 40`);
    await settle();

    const stored = JSON.stringify(recorded);
    expect(stored).not.toContain(EMAIL);
    expect(stored).not.toContain('forty-two');
    const errors = recorded.flatMap((entry) => (entry.error ? [entry.error] : []));
    expect(errors).toHaveLength(2);
    // Postgres's duplicate-key message names the constraint and quotes no
    // value; MySQL's quotes it, and the invalid integer is quoted by both.
    expect(errors.some((error) => error.includes(R))).toBe(true);
    expect(
      recorded.some(
        (entry) =>
          entry.literalsRemoved === true &&
          /SELECT \* FROM values_account WHERE email = \? AND age > \?/.test(entry.query),
      ),
    ).toBe(true);
  });
});

describe.runIf(postgresUrls.length > 0).each(postgresUrls)('read as Postgres, on %s', (url) => {
  it('keeps a quoted identifier, words or not, and replaces the values', async () => {
    const dataSource = await typeorm({ type: 'postgres', url, driver: loadDriver('pg') });
    const recorded = await watch(dataSource, { captureParameters: false });

    await dataSource.query(
      `SELECT "displayName" AS "Display Name" FROM "values_account" /* user=${EMAIL} */ WHERE "displayName" = 'Ada'`,
    );
    await settle();

    expect(JSON.stringify(recorded)).not.toContain(EMAIL);
    expect(recorded.map((entry) => entry.query)).toContain(
      'SELECT "displayName" AS "Display Name" FROM "values_account" /* ? */ WHERE "displayName" = ?',
    );
  });

  /**
   * The constraint failures whose detail quotes the row or a key, on the
   * server's own text (measured on Postgres 17.12 with pg 8.23): the message
   * names the column, the table and the constraint and stays as it was; the
   * detail loses its values.
   */
  it('takes the values out of a constraint failure’s detail and keeps its message readable', async () => {
    const { Client } = loadDriver('pg') as {
      Client: new (options: { connectionString: string }) => {
        connect(): Promise<void>;
        query(text: string, values?: unknown[]): Promise<unknown>;
        end(): Promise<void>;
      };
    };
    const client = new Client({ connectionString: url });
    await client.connect();
    cleanups.push(async () => {
      await client.query('DROP TABLE IF EXISTS nl_rd_child, nl_rd_users, nl_rd_bookings');
      await client.end();
    });
    await client.query('CREATE EXTENSION IF NOT EXISTS btree_gist');
    await client.query('DROP TABLE IF EXISTS nl_rd_child, nl_rd_users, nl_rd_bookings');
    await client.query(
      'CREATE TABLE nl_rd_users (id text PRIMARY KEY, name text NOT NULL, age int CHECK (age > 0))',
    );
    await client.query('CREATE TABLE nl_rd_child (user_id text REFERENCES nl_rd_users (id))');
    await client.query(
      'CREATE TABLE nl_rd_bookings (room int, during tsrange, EXCLUDE USING gist (room WITH =, during WITH &&))',
    );
    await client.query('INSERT INTO nl_rd_users VALUES ($1, $2, 30)', [EMAIL, 'Ada']);
    await client.query('INSERT INTO nl_rd_child VALUES ($1)', [EMAIL]);
    await client.query("INSERT INTO nl_rd_bookings VALUES (7, '[2026-01-01,2026-01-03)')");

    const failure = async (
      text: string,
      values: unknown[],
    ): Promise<{ message: string; detail: string }> => {
      const error = (await client.query(text, values).then(
        () => undefined,
        (thrown: unknown) => thrown,
      )) as { message: string; detail: string } | undefined;
      if (!error) throw new Error(`${text} did not fail`);
      return error;
    };

    const cases: [string, unknown[], string, string][] = [
      [
        'INSERT INTO nl_rd_users (id, name) VALUES ($1, NULL)',
        ['grace@example.com'],
        'null value in column "name" of relation "nl_rd_users" violates not-null constraint',
        `Failing row contains (${R}).`,
      ],
      [
        'INSERT INTO nl_rd_users (id, name, age) VALUES ($1, $2, -1)',
        ['grace@example.com', 'Grace'],
        'new row for relation "nl_rd_users" violates check constraint "nl_rd_users_age_check"',
        `Failing row contains (${R}).`,
      ],
      [
        'DELETE FROM nl_rd_users WHERE id = $1',
        [EMAIL],
        'update or delete on table "nl_rd_users" violates foreign key constraint "nl_rd_child_user_id_fkey" on table "nl_rd_child"',
        `Key (id)=(${R}) is still referenced from table "nl_rd_child".`,
      ],
      [
        'INSERT INTO nl_rd_bookings VALUES (7, $1)',
        ['[2026-01-02,2026-01-04)'],
        'conflicting key value violates exclusion constraint "nl_rd_bookings_room_during_excl"',
        `Key (room, during)=(${R}) conflicts with existing key (room, during)=(${R}).`,
      ],
    ];

    for (const [text, values, message, detail] of cases) {
      const error = await failure(text, values);
      expect(error.message).toBe(message);
      expect(redactErrorValues(error.message, R)).toBe(message);
      expect(redactErrorValues(error.detail, R)).toBe(detail);
    }
  });
});

describe.runIf(mysqlUrls.length > 0).each(mysqlUrls)('read as MySQL, on %s', (type, url) => {
  it('takes a double-quoted value as a string, and # as a comment', async () => {
    const dataSource = await typeorm({
      type,
      url,
      driver: loadDriver('mysql2'),
      connectorPackage: 'mysql2',
    });
    const recorded = await watch(dataSource, { captureParameters: false });

    await dataSource.query(`SELECT * FROM values_account WHERE email = "${EMAIL}"`);
    await dataSource.query(
      `SELECT * FROM values_account # it's the lookup\nWHERE email = '${EMAIL}'`,
    );
    await settle();

    expect(JSON.stringify(recorded)).not.toContain(EMAIL);
    expect(recorded.map((entry) => entry.query)).toEqual(
      expect.arrayContaining([
        'SELECT * FROM values_account WHERE email = ?',
        'SELECT * FROM values_account /* ? */ WHERE email = ?',
      ]),
    );
  });
});

// ---------------------------------------------------------------------------
// Prisma 6 and 7, SQLite and Postgres

interface PrismaLike {
  user: {
    create(args: unknown): Promise<unknown>;
    findUnique(args: unknown): Promise<unknown>;
    findMany(args: unknown): Promise<unknown>;
    deleteMany(): Promise<unknown>;
  };
  $queryRawUnsafe(sql: string): Promise<unknown>;
  $disconnect(): Promise<void>;
}

const installs = [
  ...prismaInstalls<PrismaLike>('sqlite'),
  ...prismaInstalls<PrismaLike>('postgresql'),
];

const watchPrisma = async (
  prisma: PrismaLike,
  query: Record<string, unknown>,
): Promise<QueryEntry['payload'][]> => {
  const recorded: QueryEntry['payload'][] = [];
  moduleRef = await Test.createTestingModule({
    providers: [
      QueryWatcher,
      {
        provide: CollectorService,
        useValue: {
          collect: async (_t: string, p: QueryEntry['payload']) => void recorded.push(p),
        },
      },
      {
        provide: NESTLENS_CONFIG,
        useValue: {
          security: { dataMasking: { sensitiveParams: ['email'] } },
          watchers: { query },
        },
      },
      { provide: DiscoveryService, useValue: { getProviders: () => [{ instance: prisma }] } },
    ],
  }).compile();
  moduleRef.get(QueryWatcher).onApplicationBootstrap();
  return recorded;
};

describe.skipIf(installs.length > 0)('query values through the real Prisma', () => {
  it.skip('needs NESTLENS_PRISMA_DIRS', () => undefined);
});

describe.runIf(installs.length > 0).each(installs)(
  'on Prisma $label',
  ({ make, engine, provider }) => {
    it('masks the values bound to a sensitive column, in the SQL Prisma sends', async () => {
      const prisma = make();
      cleanups.push(() => prisma.$disconnect());
      await prisma.user.deleteMany();
      const recorded = await watchPrisma(prisma, { captureParameters: true });

      await prisma.user.create({ data: { email: EMAIL, name: 'Ada' } });
      await prisma.user.findUnique({ where: { email: EMAIL } });
      await prisma.user.findMany({ where: { email: { in: [EMAIL, 'grace@example.com'] } } });
      await settle();

      const withValues = recorded.filter((entry) => (entry.parameters ?? []).length > 0);
      expect(withValues.length).toBeGreaterThanOrEqual(3);
      expect(JSON.stringify(recorded)).not.toContain(EMAIL);
      expect(JSON.stringify(recorded)).not.toContain('grace@example.com');
      expect(withValues.some((entry) => entry.parameters?.includes('Ada'))).toBe(true);
    });

    it('keeps no value in a statement or an error where parameters are not recorded', async () => {
      const prisma = make();
      cleanups.push(() => prisma.$disconnect());
      await prisma.user.deleteMany();
      await prisma.user.create({ data: { email: EMAIL } });
      const recorded = await watchPrisma(prisma, { captureParameters: false });

      await expect(prisma.user.create({ data: { email: EMAIL } })).rejects.toThrow();
      await prisma.$queryRawUnsafe(`SELECT * FROM "User" WHERE "email" = '${EMAIL}' AND "id" > 0`);
      await settle();

      expect(JSON.stringify(recorded)).not.toContain(EMAIL);
      expect(recorded.some((entry) => entry.error?.includes('Unique constraint failed'))).toBe(
        true,
      );
      // Prisma 6's Rust engine on SQLite takes a double-quoted run that names no
      // column as a string, so there every one of them is read as a value.
      const expected =
        provider === 'sqlite' && engine === 'query engine'
          ? 'SELECT * FROM ? WHERE ? = ? AND ? > ?'
          : 'SELECT * FROM "User" WHERE "email" = ? AND "id" > ?';
      expect(
        recorded.some((entry) => entry.literalsRemoved === true && entry.query === expected),
      ).toBe(true);
    });
  },
);
