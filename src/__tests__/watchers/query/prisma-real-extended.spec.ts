/**
 * A Prisma client built with `$extends`, on the real Prisma 6 and 7.
 *
 * An extended client hides `$on` and `$use`, so the watcher did not recognise
 * it and recorded none of its queries. The production case: a service whose
 * constructor returns `base.$extends(a).$extends(b)`, registered as a
 * provider — the instance Nest holds is the extended client. Measured on
 * 6.19.3 and 7.10.1: every extended client reaches the client it was built
 * from as `_originalClient`, the same object at every level and from the base,
 * and listeners there receive the extended client's queries and errors.
 *
 * Runs where `NESTLENS_PRISMA_DIRS` names generated installs (see
 * prisma-real-failures.spec.ts).
 *
 * Following AAA (Arrange-Act-Assert).
 */
import { describe, it, expect, afterEach } from 'vitest';
import { createRequire } from 'module';
import { join } from 'path';
import { Injectable } from '@nestjs/common';
import { DiscoveryModule } from '@nestjs/core';
import { Test, TestingModule } from '@nestjs/testing';
import { CollectorService } from '../../../core/collector.service';
import { NESTLENS_CONFIG } from '../../../nestlens.config';
import { QueryWatcher } from '../../../watchers/query/query.watcher';
import type { QueryEntry } from '../../../types';

interface PrismaLike {
  user: { findMany(): Promise<unknown>; create(args: unknown): Promise<unknown> };
  $extends(extension: unknown): PrismaLike;
  $disconnect(): Promise<void>;
}

const installs = (process.env.NESTLENS_PRISMA_DIRS ?? '')
  .split(':')
  .filter(Boolean)
  .map((directory) => {
    const load = createRequire(join(directory, 'package.json'));
    const version = (load('@prisma/client/package.json') as { version: string }).version;
    const { PrismaClient } = load('@prisma/client') as {
      PrismaClient: new (options: unknown) => PrismaLike;
    };
    const url = `file:${join(directory, 'dev.db')}`;
    const make = (): PrismaLike =>
      new PrismaClient({
        ...(version.startsWith('7')
          ? {
              adapter: new (
                load('@prisma/adapter-better-sqlite3') as {
                  PrismaBetterSqlite3: new (options: unknown) => unknown;
                }
              ).PrismaBetterSqlite3({ url }),
            }
          : { datasourceUrl: url }),
        log: [{ emit: 'event', level: 'query' }],
      });
    return [version, make] as const;
  });

let moduleRef: TestingModule | undefined;
const opened: PrismaLike[] = [];

afterEach(async () => {
  await moduleRef?.close();
  moduleRef = undefined;
  for (const client of opened.splice(0)) await client.$disconnect();
});

const twiceExtended = (base: PrismaLike): PrismaLike =>
  base
    .$extends({
      query: {
        $allOperations: ({ args, query }: { args: unknown; query: (a: unknown) => unknown }) =>
          query(args),
      },
    })
    .$extends({ model: { user: { hello: () => 'hi' } } });

const boot = async (providers: unknown[]): Promise<QueryEntry['payload'][]> => {
  const recorded: QueryEntry['payload'][] = [];
  moduleRef = await Test.createTestingModule({
    imports: [DiscoveryModule],
    providers: [
      QueryWatcher,
      {
        provide: CollectorService,
        useValue: {
          collect: async (_t: string, p: QueryEntry['payload']) => void recorded.push(p),
        },
      },
      { provide: NESTLENS_CONFIG, useValue: { watchers: { query: true } } },
      ...(providers as never[]),
    ],
  }).compile();
  moduleRef.get(QueryWatcher).onApplicationBootstrap();
  return recorded;
};

describe.skipIf(installs.length > 0)('a client built with $extends on the real Prisma', () => {
  it.skip('needs NESTLENS_PRISMA_DIRS', () => undefined);
});

describe.runIf(installs.length > 0).each(installs)('on Prisma %s', (_version, make) => {
  it('records the queries of a service whose constructor returns a twice-extended client', async () => {
    const base = make();
    opened.push(base);

    @Injectable()
    class BackendPrismaService {
      constructor() {
        return twiceExtended(base) as unknown as BackendPrismaService;
      }
    }
    const recorded = await boot([BackendPrismaService]);
    const client = moduleRef!.get(BackendPrismaService) as unknown as PrismaLike;

    await client.user.findMany();
    await expect(client.user.create({ data: { email: 1 } })).rejects.toThrow();
    await new Promise((resolve) => setTimeout(resolve, 20));

    expect(recorded.filter((p) => p.query.startsWith('SELECT'))).toHaveLength(1);
    expect(recorded.filter((p) => p.error !== undefined)).toEqual([
      expect.objectContaining({ query: 'user.create' }),
    ]);
    expect(moduleRef!.get(QueryWatcher).watcherStatus().state).toBe('recording');
  });

  it('records each query once when the base and its extensions are all providers', async () => {
    const base = make();
    opened.push(base);
    const extended = twiceExtended(base);
    const recorded = await boot([
      { provide: 'BASE', useValue: base },
      { provide: 'EXTENDED', useValue: extended },
      { provide: 'ONCE_EXTENDED', useValue: base.$extends({}) },
    ]);

    await extended.user.findMany();
    await new Promise((resolve) => setTimeout(resolve, 20));

    expect(recorded.filter((p) => p.query.startsWith('SELECT'))).toHaveLength(1);
  });
});
