/**
 * The production stance, written once in the package instead of in every
 * application.
 *
 * Recording only what failed takes five settings that are only correct
 * together, and one of them — that `filter` never sees what `sampling` drops —
 * is stated nowhere but in the collector's source. A deployment reported
 * reaching it at a hundred lines of configuration, arrived at by reading that
 * source.
 */
import { describe, it, expect, vi, afterEach } from 'vitest';
import { NestLensModule } from '../nestlens.module';
import { NESTLENS_CONFIG, NestLensConfig } from '../nestlens.config';
import { Entry } from '../types';
import { createSampler } from '../core/sampling';

const provided = (config: NestLensConfig): NestLensConfig => {
  const dynamic = NestLensModule.forRoot(config);
  const providers = [
    ...(dynamic.providers ?? []),
    ...(dynamic.imports ?? []).flatMap(
      (imported) => (imported as { providers?: unknown[] }).providers ?? [],
    ),
  ];

  const found = providers.find(
    (provider) => (provider as { provide?: unknown }).provide === NESTLENS_CONFIG,
  ) as { useValue: NestLensConfig } | undefined;

  if (!found) throw new Error('NestLens provided no configuration');

  return found.useValue;
};

const entry = (type: string, payload: Record<string, unknown>): Entry =>
  ({ type, payload }) as unknown as Entry;

const keeps = (config: NestLensConfig, candidate: Entry): boolean =>
  provided(config).filter?.(candidate) === true;

/** What the composed filter answers, awaited: an application's filter may be asynchronous. */
const settles = async (config: NestLensConfig, candidate: Entry): Promise<boolean> =>
  (await provided(config).filter?.(candidate)) === true;

/** A request id the rate keeps, and one it does not, by the collector's own sampler. */
const requestIds = (rate: number): { picked: string; passed: string } => {
  const byRate = createSampler({ rate, always: [] });
  const ids = Array.from({ length: 200 }, (_, index) => `request-${index}`);
  const picked = ids.find((id) => byRate?.shouldRecord({ requestId: id } as Entry));
  const passed = ids.find((id) => !byRate?.shouldRecord({ requestId: id } as Entry));
  if (!picked || !passed) throw new Error(`no request ids on both sides of ${rate}`);
  return { picked, passed };
};

const FAILURES: NestLensConfig = { preset: 'failures-only' };

describe('the failures-only preset', () => {
  it('records nothing ordinary', () => {
    expect(provided(FAILURES).sampling?.rate).toBe(0);
  });

  it('keeps the types a failure can arrive as', () => {
    expect(provided(FAILURES).sampling?.always).toEqual(
      expect.arrayContaining(['exception', 'graphql', 'request']),
    );
  });

  it.each([
    ['a thrown exception', 'exception', {}, true],
    ['an exception a request was answered 5xx for', 'exception', { status: 503 }, true],
    ['an exception a request was answered 4xx for', 'exception', { status: 400 }, false],
    [
      'a resolver refusing a session',
      'exception',
      { status: 401, context: 'GraphQL query Me me' },
      false,
    ],
    ['a failed operation', 'graphql', { hasErrors: true, statusCode: 500 }, true],
    ['a query the caller got wrong', 'graphql', { hasErrors: true, statusCode: 400 }, false],
    ['an operation that worked', 'graphql', { hasErrors: false, statusCode: 200 }, false],
    ['a request that failed', 'request', { statusCode: 503 }, true],
    ['a request that was refused', 'request', { statusCode: 404 }, false],
    ['a request that worked', 'request', { statusCode: 200 }, false],
    ['a job that failed', 'job', { status: 'failed' }, true],
    ['a job that completed', 'job', { status: 'completed' }, false],
  ])('%s: %s', (_name, type, payload, kept) => {
    expect(keeps(FAILURES, entry(type, payload))).toBe(kept);
  });

  it('stops paying for a GraphQL response nothing will keep', () => {
    const graphql = provided(FAILURES).watchers?.graphql;

    expect(graphql).toMatchObject({ captureResponse: false, traceFieldResolvers: false });
  });

  describe('what the application writes wins', () => {
    it('takes a rate of its own', () => {
      expect(provided({ ...FAILURES, sampling: { rate: 0.5 } }).sampling?.rate).toBe(0.5);
    });

    it('keeps the preset’s `always` when only the rate is given', () => {
      expect(provided({ ...FAILURES, sampling: { rate: 0.5 } }).sampling?.always).toContain(
        'graphql',
      );
    });

    it('does not turn on a watcher that was turned off', () => {
      expect(provided({ ...FAILURES, watchers: { graphql: false } }).watchers?.graphql).toBe(false);
    });

    it('keeps a GraphQL setting of its own beside the preset’s', () => {
      const graphql = provided({
        ...FAILURES,
        watchers: { graphql: { maxQuerySize: 1024 } },
      }).watchers?.graphql;

      expect(graphql).toMatchObject({ maxQuerySize: 1024, captureResponse: false });
    });
  });

  describe('a rate of the application’s own', () => {
    // "One request in twenty, whole, plus everything that failed": the rate
    // keeps what it picks, and the preset's narrowing applies to the rest.
    const sampled: NestLensConfig = { ...FAILURES, sampling: { rate: 0.5 } };
    const { picked, passed } = requestIds(0.5);
    const succeeded = (requestId: string): Entry =>
      ({ type: 'request', requestId, payload: { statusCode: 200 } }) as unknown as Entry;

    it('keeps a request that worked when the rate picked it', () => {
      expect(keeps(sampled, succeeded(picked))).toBe(true);
    });

    it('keeps every entry of the request the rate picked', () => {
      const operation = {
        type: 'graphql',
        requestId: picked,
        payload: { hasErrors: false, statusCode: 200 },
      } as unknown as Entry;
      expect(keeps(sampled, operation)).toBe(true);
    });

    it('leaves out a request that worked when the rate passed it over', () => {
      expect(keeps(sampled, succeeded(passed))).toBe(false);
    });

    it('keeps a failure the rate passed over', () => {
      const failed = {
        type: 'request',
        requestId: passed,
        payload: { statusCode: 500 },
      } as unknown as Entry;
      expect(keeps(sampled, failed)).toBe(true);
    });

    it('keeps everything at a rate of one', () => {
      expect(keeps({ ...FAILURES, sampling: { rate: 1 } }, succeeded(passed))).toBe(true);
    });
  });

  describe('a filter of the application’s own', () => {
    const mine: NestLensConfig = {
      ...FAILURES,
      filter: (candidate) => (candidate.payload as { path?: string }).path !== '/health',
    };

    it('narrows further rather than replacing', () => {
      // Both have to agree: this is "the failures, and this too".
      expect(keeps(mine, entry('request', { statusCode: 500, path: '/orders' }))).toBe(true);
      expect(keeps(mine, entry('request', { statusCode: 500, path: '/health' }))).toBe(false);
    });

    it('cannot bring back what the preset drops', () => {
      expect(keeps(mine, entry('request', { statusCode: 200, path: '/orders' }))).toBe(false);
    });

    it('is awaited when it answers asynchronously', async () => {
      const later: NestLensConfig = { ...FAILURES, filter: async () => false };

      expect(await settles(later, entry('request', { statusCode: 500 }))).toBe(false);
      expect(await settles(later, entry('exception', { name: 'Error' }))).toBe(false);
    });

    it('is asked only about what the preset keeps', async () => {
      const asked: Entry[] = [];
      const counting: NestLensConfig = {
        ...FAILURES,
        filter: (candidate) => {
          asked.push(candidate);
          return true;
        },
      };

      expect(await settles(counting, entry('request', { statusCode: 200 }))).toBe(false);
      expect(asked).toEqual([]);
    });
  });

  it('leaves an application without a preset exactly as it was', () => {
    const plain = provided({ watchers: { request: true } });

    expect(plain.sampling).toBeUndefined();
    expect(plain.filter).toBeUndefined();
  });
});

/**
 * What share of the entries no request owns — a cron's job, a scheduled log
 * line — the rate keeps under the preset, through both of the collector's
 * decisions: the sampler, then the filter.
 *
 * Such an entry is sampled on a coin flip rather than a hash, as nothing has
 * to give the same answer twice. The preset's filter flipped a second coin
 * for a type the sampler had already decided — one `always` does not name —
 * so a rate of 0.05 kept one in four hundred of them.
 */
describe('the failures-only preset, for entries no request owns', () => {
  afterEach(() => {
    vi.restoreAllMocks();
  });

  /** A seeded stand-in for `Math.random` (mulberry32), so the share is the same on every run. */
  const seeded = (seed: number): (() => number) => {
    let current = seed >>> 0;
    return () => {
      current = (current + 0x6d2b79f5) >>> 0;
      let mixed = current;
      mixed = Math.imul(mixed ^ (mixed >>> 15), mixed | 1);
      mixed ^= mixed + Math.imul(mixed ^ (mixed >>> 7), mixed | 61);
      return ((mixed ^ (mixed >>> 14)) >>> 0) / 4294967296;
    };
  };

  /** The share of `runs` entries the collector would keep: sampled, then filtered. */
  const keptShare = async (config: NestLensConfig, candidate: () => Entry): Promise<number> => {
    vi.spyOn(Math, 'random').mockImplementation(seeded(42));
    const effective = provided(config);
    const sampler = createSampler(effective.sampling);
    const runs = 20_000;
    let kept = 0;
    for (let index = 0; index < runs; index += 1) {
      const next = candidate();
      if (sampler && !sampler.shouldRecord(next)) continue;
      if ((await effective.filter?.(next)) === false) continue;
      kept += 1;
    }
    return kept / runs;
  };

  const completedJob = (): Entry => entry('job', { status: 'completed', name: 'email' });

  it('keeps the rate of a type the sampler decides, not the rate squared', async () => {
    const share = await keptShare(
      { preset: 'failures-only', sampling: { rate: 0.05, always: ['exception'] } },
      completedJob,
    );

    expect(share).toBeGreaterThan(0.04);
    expect(share).toBeLessThan(0.06);
  });

  it('keeps the rate of a type `always` names, which the filter alone decides', async () => {
    const share = await keptShare(
      { preset: 'failures-only', sampling: { rate: 0.05 } },
      completedJob,
    );

    expect(share).toBeGreaterThan(0.04);
    expect(share).toBeLessThan(0.06);
  });

  it('keeps the rate of a query no request ran', async () => {
    const share = await keptShare({ preset: 'failures-only', sampling: { rate: 0.05 } }, () =>
      entry('query', { query: 'SELECT 1', duration: 1 }),
    );

    expect(share).toBeGreaterThan(0.04);
    expect(share).toBeLessThan(0.06);
  });
});
