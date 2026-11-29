import { createRequire } from 'module';
import { existsSync, readFileSync } from 'fs';
import { join } from 'path';

/** Which of Prisma's engines a generated client runs. */
export type PrismaEngine = 'query engine' | 'client engine';

/** The database an install's client was generated for. */
export type PrismaProvider = 'sqlite' | 'postgresql';

export interface PrismaInstall<Client> {
  /** `6.19.3 (query engine, sqlite)`: version, engine and database, as a suite's title. */
  label: string;
  version: string;
  engine: PrismaEngine;
  provider: PrismaProvider;
  /** A client on the install's database, with query events on. */
  make: () => Client;
}

const ADAPTERS: Record<PrismaProvider, string> = {
  sqlite: '@prisma/adapter-better-sqlite3',
  postgresql: '@prisma/adapter-pg',
};

/**
 * The generated Prisma installs `NESTLENS_PRISMA_DIRS` names, `:`-separated,
 * that were generated for `provider`.
 *
 * Each directory holds a client generated for `model User { id, email
 * @unique, name? }`. A SQLite install has its `dev.db`; a Postgres one names
 * its database in a `database-url` file. One with the database's driver
 * adapter installed (`@prisma/adapter-better-sqlite3`, `@prisma/adapter-pg`) is
 * built on it, which Prisma 7 needs and Prisma 6 needs for
 * `engineType = "client"`; one without it runs Prisma 6's Rust query engine.
 */
export const prismaInstalls = <Client>(
  provider: PrismaProvider = 'sqlite',
): PrismaInstall<Client>[] =>
  (process.env.NESTLENS_PRISMA_DIRS ?? '')
    .split(':')
    .filter(Boolean)
    .filter((directory) =>
      provider === 'postgresql'
        ? existsSync(join(directory, 'database-url'))
        : !existsSync(join(directory, 'database-url')),
    )
    .map((directory) => {
      const load = createRequire(join(directory, 'package.json'));
      const version = (load('@prisma/client/package.json') as { version: string }).version;
      const { PrismaClient } = load('@prisma/client') as {
        PrismaClient: new (options: unknown) => Client;
      };
      const url =
        provider === 'postgresql'
          ? readFileSync(join(directory, 'database-url'), 'utf8').trim()
          : `file:${join(directory, 'dev.db')}`;
      const adapterName = ADAPTERS[provider];
      const withAdapter = existsSync(join(directory, 'node_modules', adapterName));
      const adapter = (): unknown => {
        const adapterModule = load(adapterName) as Record<
          string,
          new (options: unknown) => unknown
        >;
        if (provider === 'postgresql') return new adapterModule.PrismaPg({ connectionString: url });
        const Sqlite = adapterModule.PrismaBetterSqlite3 ?? adapterModule.PrismaBetterSQLite3;
        return new Sqlite({ url });
      };
      const engine: PrismaEngine = withAdapter ? 'client engine' : 'query engine';

      return {
        label: `${version} (${engine}, ${provider})`,
        version,
        engine,
        provider,
        make: (): Client =>
          new PrismaClient({
            ...(withAdapter ? { adapter: adapter() } : { datasourceUrl: url }),
            log: [{ emit: 'event', level: 'query' }],
          }),
      };
    });
