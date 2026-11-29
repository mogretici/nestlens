/**
 * An N+1 through the real Prisma 6 and 7.
 *
 * Prisma reports a statement through its `query` log event, raised by the
 * engine rather than by the call that ran it, so whether the event still
 * belongs to the request that made the call decides whether a request's
 * repeats can be counted at all. Measured here: a lookup run once per row
 * inside a request is found and every run tagged, and two requests running
 * the same lookup side by side are counted apart.
 *
 * Runs where `NESTLENS_PRISMA_DIRS` names generated installs (see
 * prisma-real-failures.spec.ts).
 *
 * Following AAA (Arrange-Act-Assert).
 */
import { describe, it, expect, afterEach } from 'vitest';
import { prismaInstalls } from '../../support/prisma-installs';
import { DiscoveryModule } from '@nestjs/core';
import { Test, TestingModule } from '@nestjs/testing';
import { CollectorService } from '../../../core/collector.service';
import { TagService } from '../../../core/tag.service';
import { runInRequestContext } from '../../../core/request-context';
import { NESTLENS_CONFIG, NestLensConfig } from '../../../nestlens.config';
import { QueryWatcher } from '../../../watchers/query/query.watcher';
import { NPlusOneDetector } from '../../../watchers/query/n-plus-one-detector';

interface PrismaLike {
  user: { findUnique(args: unknown): Promise<unknown> };
  $disconnect(): Promise<void>;
}

const installs = prismaInstalls<PrismaLike>();
const onClientEngine = installs.filter((install) => install.engine === 'client engine');
const onQueryEngine = installs.filter((install) => install.engine === 'query engine');

let moduleRef: TestingModule | undefined;
const opened: PrismaLike[] = [];

afterEach(async () => {
  await moduleRef?.close();
  moduleRef = undefined;
  for (const client of opened.splice(0)) await client.$disconnect();
});

const CONFIG: NestLensConfig = {
  watchers: { query: { nPlusOne: { minRepeats: 5, minTotalDuration: 0 } } },
};

/** The watcher on a real client, saving each entry under the next id. */
const boot = async (client: PrismaLike) => {
  const saved: { id: number; requestId?: string; query: string }[] = [];
  const tagged: number[] = [];
  moduleRef = await Test.createTestingModule({
    imports: [DiscoveryModule],
    providers: [
      QueryWatcher,
      NPlusOneDetector,
      { provide: 'PRISMA', useValue: client },
      { provide: NESTLENS_CONFIG, useValue: CONFIG },
      { provide: TagService, useValue: { addTags: async (id: number) => void tagged.push(id) } },
      {
        provide: CollectorService,
        useValue: {
          collect: async (
            _type: string,
            payload: { query: string },
            requestId?: string,
            onSaved?: (id: number) => void,
          ) => {
            const id = saved.length + 1;
            saved.push({ id, requestId, query: payload.query });
            onSaved?.(id);
          },
        },
      },
    ],
  }).compile();
  moduleRef.get(QueryWatcher).onApplicationBootstrap();
  return { saved, tagged, detector: moduleRef.get(NPlusOneDetector) };
};

const lookups = async (client: PrismaLike, ids: number[], pause = 0): Promise<void> => {
  for (const id of ids) {
    await client.user.findUnique({ where: { id } });
    if (pause) await new Promise((resolve) => setTimeout(resolve, pause));
  }
};

const settle = () => new Promise((resolve) => setTimeout(resolve, 20));

describe.skipIf(installs.length > 0)('N+1 detection on the real Prisma', () => {
  it.skip('needs NESTLENS_PRISMA_DIRS', () => undefined);
});

describe.runIf(onClientEngine.length > 0).each(onClientEngine)('on Prisma $label', ({ make }) => {
  it('finds a lookup run once per row in a request, and tags every run', async () => {
    const client = make();
    opened.push(client);
    const { saved, tagged, detector } = await boot(client);

    await runInRequestContext('r1', () => lookups(client, [1, 2, 3, 4, 5, 6]));
    await settle();

    const runs = saved.filter((entry) => /from .*user/i.test(entry.query));
    expect(runs).toHaveLength(6);
    expect(tagged.sort((a, b) => a - b)).toEqual(runs.map((entry) => entry.id));
    expect(detector.finish('r1')).toEqual([
      expect.objectContaining({
        count: 6,
        query: expect.stringMatching(/^select .*from .*user.* where .*= \?/),
      }),
    ]);
  });

  it('counts two requests running the same lookup side by side apart', async () => {
    const client = make();
    opened.push(client);
    const { tagged, detector } = await boot(client);

    await Promise.all([
      runInRequestContext('a', () => lookups(client, [1, 2, 3], 2)),
      runInRequestContext('b', () => lookups(client, [4, 5, 6], 2)),
    ]);
    await settle();

    expect(tagged).toEqual([]);
    expect(detector.finish('a')).toEqual([]);
    expect(detector.finish('b')).toEqual([]);
  });
});

/*
 * The Rust query engine raises its query events from native code, outside the
 * async context of the call: these queries belong to no request, so there is
 * nothing to count them against. The status says so, with the change that
 * fixes it.
 */
describe.runIf(onQueryEngine.length > 0).each(onQueryEngine)('on Prisma $label', ({ make }) => {
  it('records the lookups, says they belong to no request, and finds no N+1', async () => {
    const client = make();
    opened.push(client);
    const { saved, tagged, detector } = await boot(client);

    await runInRequestContext('r1', () => lookups(client, [1, 2, 3, 4, 5, 6]));
    await settle();

    expect(saved.filter((entry) => /from .*user/i.test(entry.query))).toHaveLength(6);
    expect(tagged).toEqual([]);
    expect(detector.finish('r1')).toEqual([]);
    expect(moduleRef!.get(QueryWatcher).watcherStatus().reason).toContain('engineType = "client"');
  });
});
