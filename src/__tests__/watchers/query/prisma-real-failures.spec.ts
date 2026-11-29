/**
 * A failed Prisma query, on the real Prisma 6.14+ and 7.
 *
 * Prisma 6.14 removed `$use`, the only path that ever filled a query entry's
 * `error`, and the `query` log event the watcher records from instead carries
 * no outcome. Measured on 6.19.3 and 7.10.1 against SQLite:
 *
 * - Prisma 7 emits no `query` event for a statement that fails, nor does 6.19
 *   with `engineType = "client"`.
 * - Prisma 6.19 on its Rust query engine emits one, like any other — the
 *   engine logs the statement it ran, with no word of how it ended.
 * - Both emit an `error` log event for the failed operation, `{ message,
 *   target }`: the target is the operation (`user.create`,
 *   `$queryRawUnsafe`), and the message ends with what failed, after the call
 *   site and the call's arguments.
 *
 * So a failed operation is recorded from the `error` event, once, as its
 * target with the message's last line. On Prisma 6 its SQL is recorded as
 * well, from the `query` event, without the failure: nothing ties one to the
 * other.
 *
 * Prisma needs a generated client, so the installs live outside the
 * repository: this runs where `NESTLENS_PRISMA_DIRS` names them (directories,
 * `:`-separated, each with a generated client for `model User { id, email
 * @unique, name? }`, a SQLite `dev.db`, and for Prisma 7 and Prisma 6's
 * client engine `@prisma/adapter-better-sqlite3`; see
 * `support/prisma-installs.ts`).
 *
 * Following AAA (Arrange-Act-Assert).
 */
import { describe, it, expect } from 'vitest';
import { prismaInstalls } from '../../support/prisma-installs';
import { Test } from '@nestjs/testing';
import { DiscoveryService } from '@nestjs/core';
import { CollectorService } from '../../../core/collector.service';
import { NESTLENS_CONFIG } from '../../../nestlens.config';
import { QueryWatcher } from '../../../watchers/query/query.watcher';
import type { QueryEntry } from '../../../types';

interface PrismaLike {
  user: {
    create(args: unknown): Promise<unknown>;
    deleteMany(): Promise<unknown>;
  };
  $queryRawUnsafe(sql: string): Promise<unknown>;
  $disconnect(): Promise<void>;
}

const installs = prismaInstalls<PrismaLike>();

const recordedFrom = async (prisma: PrismaLike): Promise<QueryEntry['payload'][]> => {
  const recorded: QueryEntry['payload'][] = [];
  const moduleRef = await Test.createTestingModule({
    providers: [
      QueryWatcher,
      {
        provide: CollectorService,
        useValue: {
          collect: async (_t: string, p: QueryEntry['payload']) => void recorded.push(p),
        },
      },
      { provide: NESTLENS_CONFIG, useValue: { watchers: { query: true } } },
      { provide: DiscoveryService, useValue: { getProviders: () => [{ instance: prisma }] } },
    ],
  }).compile();
  moduleRef.get(QueryWatcher).onApplicationBootstrap();
  return recorded;
};

// With no install named there is nothing to run, and `describe.each([])`
// declares no suite at all, which Vitest reports as a failed file.
describe.skipIf(installs.length > 0)('a failed operation on the real Prisma', () => {
  it.skip('needs NESTLENS_PRISMA_DIRS', () => undefined);
});

describe.runIf(installs.length > 0).each(installs)('on Prisma $label', ({ engine, make }) => {
  it('records a failed operation once, with what failed', async () => {
    const prisma = make();
    await prisma.user.deleteMany();
    await prisma.user.create({ data: { email: 'taken@example.com' } });
    const recorded = await recordedFrom(prisma);

    await expect(prisma.user.create({ data: { email: 'taken@example.com' } })).rejects.toThrow();
    await new Promise((resolve) => setTimeout(resolve, 20));
    await prisma.$disconnect();

    const failed = recorded.filter((entry) => entry.error !== undefined);
    expect(failed).toEqual([
      expect.objectContaining({
        query: 'user.create',
        source: 'prisma',
        error: 'Unique constraint failed on the fields: (`email`)',
      }),
    ]);
    // Prisma 6's Rust query engine also reports the statement it ran, with no
    // outcome; the client engine — Prisma 7's, and 6's with
    // `engineType = "client"` — reports none for a failure.
    const inserts = recorded.filter((entry) => entry.query.startsWith('INSERT'));
    expect(inserts).toHaveLength(engine === 'client engine' ? 0 : 1);
    expect(inserts.every((entry) => entry.error === undefined)).toBe(true);
  });

  it('records a validation failure, which runs no SQL, without the arguments', async () => {
    const prisma = make();
    const recorded = await recordedFrom(prisma);

    await expect(
      prisma.user.create({ data: { email: 1, name: 'hunter2-secret' } }),
    ).rejects.toThrow();
    await new Promise((resolve) => setTimeout(resolve, 20));
    await prisma.$disconnect();

    expect(recorded).toEqual([
      expect.objectContaining({
        query: 'user.create',
        error: expect.stringContaining('Argument `email`'),
      }),
    ]);
    expect(JSON.stringify(recorded)).not.toContain('hunter2-secret');
  });
});
