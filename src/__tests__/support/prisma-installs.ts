import { createRequire } from 'module';
import { existsSync } from 'fs';
import { join } from 'path';

/** Which of Prisma's engines a generated client runs. */
export type PrismaEngine = 'query engine' | 'client engine';

export interface PrismaInstall<Client> {
  /** `6.19.3 (query engine)`: the version and the engine, as a suite's title. */
  label: string;
  version: string;
  engine: PrismaEngine;
  /** A client on the install's `dev.db`, with query events on. */
  make: () => Client;
}

const ADAPTER = '@prisma/adapter-better-sqlite3';

/**
 * The generated Prisma installs `NESTLENS_PRISMA_DIRS` names, `:`-separated.
 *
 * Each directory holds a client generated for `model User { id, email
 * @unique, name? }` and a SQLite `dev.db`. One with `@prisma/adapter-better-sqlite3`
 * installed is built on that adapter, which Prisma 7 needs and Prisma 6 needs
 * for `engineType = "client"`; one without it runs Prisma 6's Rust query
 * engine.
 */
export const prismaInstalls = <Client>(): PrismaInstall<Client>[] =>
  (process.env.NESTLENS_PRISMA_DIRS ?? '')
    .split(':')
    .filter(Boolean)
    .map((directory) => {
      const load = createRequire(join(directory, 'package.json'));
      const version = (load('@prisma/client/package.json') as { version: string }).version;
      const { PrismaClient } = load('@prisma/client') as {
        PrismaClient: new (options: unknown) => Client;
      };
      const url = `file:${join(directory, 'dev.db')}`;
      const withAdapter = existsSync(join(directory, 'node_modules', ADAPTER));
      const adapterClass = (): new (options: unknown) => unknown => {
        const adapterModule = load(ADAPTER) as Record<string, new (options: unknown) => unknown>;
        return adapterModule.PrismaBetterSqlite3 ?? adapterModule.PrismaBetterSQLite3;
      };
      const engine: PrismaEngine = withAdapter ? 'client engine' : 'query engine';

      return {
        label: `${version} (${engine})`,
        version,
        engine,
        make: (): Client =>
          new PrismaClient({
            ...(withAdapter ? { adapter: new (adapterClass())({ url }) } : { datasourceUrl: url }),
            log: [{ emit: 'event', level: 'query' }],
          }),
      };
    });
