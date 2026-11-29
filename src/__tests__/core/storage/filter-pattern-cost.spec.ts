/**
 * A filter must not cost more than the store it walks.
 *
 * A path pattern was compiled with `new RegExp` for every entry it was tested
 * against, and a filtered walk tests every entry in the store against every
 * pattern the query carries — a hundred of them, by the same limit that bounds
 * every other filter array. Measured over ten thousand entries:
 *
 * ```text
 * 100 patterns  ->  1,000,000 compilations, 2,749ms
 * ```
 *
 * all of it on the event loop of the application being watched, from one query
 * string. The same query is 253ms with each pattern compiled once.
 *
 * What is measured is the compilations, counted, not the milliseconds: a
 * wall-clock bound on a loaded runner failed for reasons that had nothing to
 * do with the filter, and the count is what scales with the store.
 */
import { describe, it, expect, beforeAll, afterAll, afterEach, vi } from 'vitest';
import { MemoryStorage } from '../../../core/storage/memory.storage';
import { Entry } from '../../../types';

const ENTRIES = 10_000;

/** Counts every `new RegExp` while `work` runs, by standing in for the global constructor. */
const compilationsDuring = async (work: () => Promise<unknown>): Promise<number> => {
  const Original = globalThis.RegExp;
  let compiled = 0;
  const Counting = new Proxy(Original, {
    construct(target, args: [string | RegExp, string?]) {
      compiled += 1;
      return new target(...args);
    },
  });
  globalThis.RegExp = Counting;
  try {
    await work();
  } finally {
    globalThis.RegExp = Original;
  }
  return compiled;
};

/** Patterns no earlier query compiled, so the memo cannot answer for them. */
let run = 0;
const fresh = (pattern: string, count: number): string[] =>
  Array.from({ length: count }, (_, i) => `${pattern}${(run += 1)}-${i}`);

describe('the cost of a path filter', () => {
  vi.setConfig({ testTimeout: 60_000, hookTimeout: 60_000 });

  let storage: MemoryStorage;

  beforeAll(async () => {
    storage = new MemoryStorage({ maxEntries: ENTRIES });
    await storage.initialize();

    const batch: Entry[] = [];
    for (let i = 0; i < ENTRIES; i += 1) {
      batch.push({
        type: 'request',
        payload: {
          method: 'GET',
          url: `/x/${i}`,
          path: `/some/quite/long/path/segment/${i}`,
          statusCode: 200,
          duration: 1,
        },
        createdAt: new Date().toISOString(),
      } as unknown as Entry);

      if (batch.length === 500) await storage.saveBatch(batch.splice(0));
    }
  });

  afterAll(async () => {
    await storage.close();
  });

  afterEach(() => {
    vi.restoreAllMocks();
  });

  const filter = (paths: string[]) =>
    storage.findWithCursor('request', { limit: 50, filters: { paths } });

  it('compiles a hostile set of patterns once each, not once per entry', async () => {
    const hostile = fresh('*a*b*c*d*e*f*g*h*i*j*k*'.repeat(3), 100);

    // A hundred patterns over ten thousand entries: a hundred compilations,
    // where it was a million.
    expect(await compilationsDuring(() => filter(hostile))).toBe(100);
  });

  it('compiles an ordinary pattern once, and not again for the next query', async () => {
    const [ordinary] = fresh('/some/*', 1);

    expect(await compilationsDuring(() => filter([ordinary]))).toBe(1);
    expect(await compilationsDuring(() => filter([ordinary]))).toBe(0);
  });

  it('still matches what the pattern means', async () => {
    const page = await storage.findWithCursor('request', {
      limit: 5,
      filters: { paths: ['/some/*'] },
    });

    expect(page.meta.total).toBe(ENTRIES);
  });

  it('still matches nothing when the pattern matches nothing', async () => {
    const page = await storage.findWithCursor('request', {
      limit: 5,
      filters: { paths: ['/nowhere/*'] },
    });

    expect(page.meta.total).toBe(0);
  });

  it('still treats a pattern without a wildcard as a substring', async () => {
    const page = await storage.findWithCursor('request', {
      limit: 5,
      filters: { paths: ['quite/long'] },
    });

    expect(page.meta.total).toBe(ENTRIES);
  });

  it('still keeps regular-expression characters literal', async () => {
    const page = await storage.findWithCursor('request', {
      limit: 5,
      filters: { paths: ['/some/quite.long/*'] },
    });

    expect(page.meta.total).toBe(0);
  });
});
