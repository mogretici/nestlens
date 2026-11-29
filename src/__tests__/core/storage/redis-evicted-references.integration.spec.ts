/**
 * Every structure that holds an entry's id lets go of it when the entry goes —
 * including an entry Redis evicted.
 *
 * Besides the sorted sets, an id sits in its request's set, its family's set
 * and one set per tag. Which of them held it was read from the entry's hash
 * (`requestId`, `familyHash`) and its own tag set, and under `allkeys-lru`
 * those are exactly the keys that are evicted: the id stayed in the rest for
 * good. CekuApp's staging database held 4,383 keys in about 118 MB after
 * roughly 170,000 evictions — almost all of it ids of entries that no longer
 * existed, in sets that are written on every entry and so are never the least
 * recently used.
 */
import { describe, it, expect, beforeEach, afterEach, vi } from 'vitest';
import Redis from 'ioredis';
import { RedisStorage } from '../../../core/storage/redis.storage';
import { Entry } from '../../../types';

const REDIS_URL = process.env.REDIS_URL;
const PREFIX = 'nestlens-evicted-refs-test:';
const CEILING = 300;

const entry = (i: number): Entry =>
  ({
    type: 'exception',
    requestId: `r${Math.floor(i / 2)}`,
    payload: { name: 'Error', message: `m${i}` },
  }) as unknown as Entry;

/** The structures whose members are entry ids, by key. */
const ID_HOLDERS = /^(entries:(all|createdAt|type:.+|request:.+)|family:.+|tags:index:.+)$/;

describe.skipIf(!REDIS_URL)('Redis structures holding the id of an evicted entry', () => {
  vi.setConfig({ testTimeout: 60_000, hookTimeout: 60_000 });

  let storage: RedisStorage;
  let raw: Redis;
  const connection = (): { host: string; port: number; db: number } => {
    const url = new URL(REDIS_URL!);
    return { host: url.hostname, port: Number(url.port || 6379), db: 12 };
  };

  const keys = async (): Promise<string[]> => {
    const found: string[] = [];
    let cursor = '0';
    do {
      const [next, batch] = await raw.scan(cursor, 'MATCH', `${PREFIX}*`, 'COUNT', 1000);
      cursor = next;
      found.push(...batch.map((key) => key.slice(PREFIX.length)));
    } while (cursor !== '0');
    return found;
  };

  /** Ids held anywhere whose entry is gone. */
  const orphans = async (): Promise<string[]> => {
    const found: string[] = [];
    for (const key of await keys()) {
      if (!ID_HOLDERS.test(key)) continue;
      const kind = await raw.type(`${PREFIX}${key}`);
      const ids =
        kind === 'zset'
          ? await raw.zrange(`${PREFIX}${key}`, 0, -1)
          : await raw.smembers(`${PREFIX}${key}`);
      for (const id of ids) {
        if (!(await raw.exists(`${PREFIX}entries:${id}`))) found.push(`${key} ${id}`);
      }
    }
    return found;
  };

  const write = async (from: number, count: number): Promise<number[]> => {
    const ids: number[] = [];
    for (let at = from; at < from + count; at += 50) {
      const saved = await storage.saveBatch(Array.from({ length: 50 }, (_, i) => entry(at + i)));
      for (const { id } of saved) {
        await storage.addTags(id!, ['ERROR', `USER:${id! % 7}`]);
        await storage.updateFamilyHash(id!, `family-${id! % 5}`);
        ids.push(id!);
      }
    }
    return ids;
  };

  /** What `allkeys-lru` takes: an entry's hash and its own tag set, rarely read either. */
  const evict = async (ids: number[]): Promise<void> => {
    const evicting = raw.pipeline();
    for (const id of ids) {
      evicting.del(`${PREFIX}entries:${id}`);
      evicting.del(`${PREFIX}tags:${id}`);
    }
    await evicting.exec();
  };

  beforeEach(async () => {
    raw = new Redis(connection());
    storage = new RedisStorage({ ...connection(), keyPrefix: PREFIX, maxEntries: CEILING });
    await storage.initialize();
    await storage.clear();
    await storage.initialize();
  });

  afterEach(async () => {
    await storage.clear();
    await storage.close();
    raw.disconnect();
  });

  it('pruning leaves no id of an evicted entry anywhere, and no empty set behind', async () => {
    const ids = await write(0, CEILING);
    await evict(ids.slice(0, CEILING / 3));

    await storage.prune(new Date(Date.now() + 1_000));

    expect(await orphans()).toEqual([]);
    expect((await keys()).filter((key) => ID_HOLDERS.test(key) || key.startsWith('tags:'))).toEqual(
      ['tags:names'],
    );
  });

  it('the ceiling does the same as it turns the store over', async () => {
    const ids = await write(0, CEILING);
    await evict(ids.slice(0, CEILING / 3));

    await write(CEILING, CEILING);

    expect(await orphans()).toEqual([]);
  });

  it('an upgrade repairs a store an earlier version left them in', async () => {
    const ids = await write(0, CEILING);
    await evict(ids.slice(0, CEILING / 3));
    // As 0.21.0 left it: no record of where the evicted ids are, and the
    // indexes written in the old layout.
    await raw.del(`${PREFIX}entries:refs`, `${PREFIX}schema`);

    const upgraded = new RedisStorage({ ...connection(), keyPrefix: PREFIX, maxEntries: CEILING });
    await upgraded.initialize();
    await upgraded.close();

    expect(await orphans()).toEqual([]);
    expect(await storage.count()).toBe(CEILING - CEILING / 3);
  });
});
