/**
 * An entry Redis evicted, and the ids it left behind.
 *
 * Under `maxmemory-policy allkeys-lru` an instance over its memory limit
 * evicts keys, and an entry's hash — read once, when it is listed — is the
 * least recently used thing NestLens has. Its id stayed in every sorted set.
 * Removing an entry read its hash to learn which indexes held it, found none
 * and skipped it, so the id was never removed: not by the ceiling, not by
 * pruning. Each eviction added one for good, `count()` and `/api/stats`
 * counted them, and the ceiling, trying to delete the oldest, kept choosing
 * ids that were already gone. Measured on CekuApp's staging (128 MB,
 * `allkeys-lru`): about 190,000 entries reported against `maxEntries:
 * 100_000`. Reproduced here with four rounds of a hundred evictions against
 * a ceiling of 300.
 */
import { describe, it, expect, beforeAll, afterAll, vi } from 'vitest';
import Redis from 'ioredis';
import { RedisStorage } from '../../../core/storage/redis.storage';
import { Entry, EntryType } from '../../../types';

const REDIS_URL = process.env.REDIS_URL;
const PREFIX = 'nestlens-evicted-test:';
const CEILING = 300;
/** How far past the ceiling one check interval lets it go. */
const CHECK_EVERY = 100;

const entry = (i: number): Entry =>
  ({
    type: (i % 2 === 0 ? 'log' : 'request') as EntryType,
    requestId: `r${i}`,
    payload: { level: 'info', message: `m${i}`, method: 'GET', url: '/x', statusCode: 200 },
  }) as unknown as Entry;

describe.skipIf(!REDIS_URL)('Redis entries evicted under memory pressure', () => {
  vi.setConfig({ testTimeout: 60_000, hookTimeout: 60_000 });

  let storage: RedisStorage;
  let raw: Redis;

  const write = async (from: number, count: number): Promise<void> => {
    for (let at = from; at < from + count; at += 50) {
      await storage.saveBatch(Array.from({ length: 50 }, (_, i) => entry(at + i)));
    }
  };

  /** What `allkeys-lru` does to the oldest entries: their hashes go, nothing else. */
  const evictOldest = async (how: number): Promise<string[]> => {
    const listed = await raw.zrange(`${PREFIX}entries:all`, 0, -1);
    const present = await Promise.all(listed.map((id) => raw.exists(`${PREFIX}entries:${id}`)));
    const ids = listed.filter((_, index) => present[index] === 1).slice(0, how);
    const evict = raw.pipeline();
    for (const id of ids) evict.del(`${PREFIX}entries:${id}`);
    await evict.exec();
    return ids;
  };

  beforeAll(async () => {
    const url = new URL(REDIS_URL!);
    const connection = { host: url.hostname, port: Number(url.port || 6379), db: 12 };
    raw = new Redis(connection);
    storage = new RedisStorage({ ...connection, keyPrefix: PREFIX, maxEntries: CEILING });
    await storage.initialize();
    await storage.clear();
  });

  afterAll(async () => {
    await storage.clear();
    await storage.close();
    raw.disconnect();
  });

  it('holds the ceiling when the oldest entries were evicted', async () => {
    await write(0, CEILING);

    // Memory pressure is not one event: each round evicts the oldest again.
    for (let round = 0; round < 4; round += 1) {
      await evictOldest(100);
      await write(CEILING * (round + 1), CEILING);
    }

    expect(await storage.count()).toBeLessThanOrEqual(CEILING + CHECK_EVERY);
    expect((await storage.getStats()).total).toBeLessThanOrEqual(CEILING + CHECK_EVERY);
  });

  it('takes an evicted entry out of every index it was in', async () => {
    const evicted = await evictOldest(50);

    // Pruning everything up to now reaches every one of them.
    await storage.prune(new Date(Date.now() + 1_000));

    const indexes = [
      'entries:all',
      'entries:createdAt',
      'entries:type:log',
      'entries:type:request',
      'entries:type:request:rest',
    ];
    for (const index of indexes) {
      const left = await raw.zmscore(`${PREFIX}${index}`, ...evicted);
      expect(left.filter((score) => score !== null)).toEqual([]);
    }
    expect(await storage.count()).toBe(0);
  });

  it('asks the server it is connected to', async () => {
    const [, policy] = (await raw.config('GET', 'maxmemory-policy')) as string[];
    const internals = storage as unknown as {
      logger: { warn: (message: string) => void };
      warnAboutEviction: (client: unknown) => Promise<void>;
    };
    const warn = vi.spyOn(internals.logger, 'warn').mockImplementation(() => undefined);

    await internals.warnAboutEviction(raw);

    expect(warn).toHaveBeenCalledTimes(policy?.startsWith('allkeys-') ? 1 : 0);
  });
});

describe('the eviction policy, said at startup', () => {
  /** Never connected: the check is handed a client that answers CONFIG. */
  const policyCheck = async (policy: string, maxmemory = '134217728'): Promise<string[]> => {
    const checked = new RedisStorage({ keyPrefix: PREFIX });
    const internals = checked as unknown as {
      logger: { warn: (message: string) => void };
      warnAboutEviction: (client: unknown) => Promise<void>;
    };
    const warn = vi.spyOn(internals.logger, 'warn').mockImplementation(() => undefined);
    const client = {
      config: vi.fn(async (_get: string, name: string) =>
        name === 'maxmemory-policy' ? ['maxmemory-policy', policy] : ['maxmemory', maxmemory],
      ),
    };

    await internals.warnAboutEviction(client);

    return warn.mock.calls.map(([message]) => message);
  };

  it.each(['allkeys-lru', 'allkeys-lfu', 'allkeys-random'])('warns under %s', async (policy) => {
    const [warning] = await policyCheck(policy);

    expect(warning).toContain(`maxmemory-policy ${policy}`);
    expect(warning).toContain('128 MB');
    expect(warning).toContain('noeviction');
  });

  it.each(['noeviction', 'volatile-lru', 'volatile-ttl'])(
    'says nothing under %s',
    async (policy) => {
      expect(await policyCheck(policy)).toEqual([]);
    },
  );

  it('says nothing where CONFIG is not allowed, as on managed Redis', async () => {
    const checked = new RedisStorage({ keyPrefix: PREFIX });
    const internals = checked as unknown as {
      logger: { warn: (message: string) => void };
      warnAboutEviction: (client: unknown) => Promise<void>;
    };
    const warn = vi.spyOn(internals.logger, 'warn').mockImplementation(() => undefined);

    await internals.warnAboutEviction({
      config: async () => {
        throw new Error("ERR unknown command 'CONFIG'");
      },
    });

    expect(warn).not.toHaveBeenCalled();
  });
});
