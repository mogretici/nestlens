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
const ID_HOLDERS = /^(entries:(all|createdAt|type:.+|request:.+)|family:.+|tags:index:.+)$/s;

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
    await storage.repaired;
    await storage.clear();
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

  /** As 0.21.0 left a store: no references, no repair done, schema 5. */
  const asLeftBy0210 = async (): Promise<void> => {
    await raw.del(`${PREFIX}entries:refs`, `${PREFIX}repair`);
    await raw.set(`${PREFIX}schema`, '5');
  };

  const reopen = async (): Promise<RedisStorage> => {
    const reopened = new RedisStorage({ ...connection(), keyPrefix: PREFIX, maxEntries: CEILING });
    await reopened.initialize();
    return reopened;
  };

  it('an upgrade repairs a store an earlier version left them in', async () => {
    const ids = await write(0, CEILING);
    await evict(ids.slice(0, CEILING / 3));
    await asLeftBy0210();

    const upgraded = await reopen();
    await upgraded.repaired;
    await upgraded.close();

    expect(await orphans()).toEqual([]);
    expect(await storage.count()).toBe(CEILING - CEILING / 3);
    expect(await raw.hget(`${PREFIX}repair`, 'phase')).toBe('done');
  });

  /**
   * Inside `initialize()` the repair held startup for 15 s at 100,000 entries
   * on loopback, and as the schema was written only at the end, a start a
   * health probe killed first began it again every time.
   */
  it('runs after initialize() has resolved, while the store is served', async () => {
    const ids = await write(0, CEILING);
    await evict(ids.slice(0, CEILING / 3));
    await asLeftBy0210();

    const upgraded = await reopen();
    const phaseAtStart = await raw.hget(`${PREFIX}repair`, 'phase');
    const served = await upgraded.findWithCursor(undefined, { limit: 50 });
    await upgraded.repaired;
    await upgraded.close();

    expect(phaseAtStart).not.toBe('done');
    expect(served.data).toHaveLength(50);
    expect(served.data.every((entry) => typeof entry.id === 'number')).toBe(true);
    expect(await orphans()).toEqual([]);
  });

  it('a repair stopped by a restart carries on from where it was', async () => {
    const ids = await write(0, CEILING);
    await evict(ids.slice(0, CEILING / 3));
    await asLeftBy0210();
    // Stopped after the entries were read up to the hundred-and-fiftieth: the
    // ones before it would not be visited again.
    await raw.hset(`${PREFIX}repair`, 'phase', 'entries', 'after', String(ids[149]));

    const resumed = await reopen();
    await resumed.repaired;
    await resumed.close();

    const left = await orphans();
    const evictedBefore = new Set(ids.slice(0, 100).map(String));
    // The sorted sets are walked from where it stopped, so the evicted
    // entries before it are still listed there; the sets are swept whole.
    expect(left.length).toBeGreaterThan(0);
    expect(left.every((line) => /^entries:(all|createdAt|type:)/.test(line))).toBe(true);
    expect(left.every((line) => evictedBefore.has(line.split(' ')[1]!))).toBe(true);
    expect(await raw.hget(`${PREFIX}repair`, 'phase')).toBe('done');
  });

  it('stops between steps when the storage is closed, and the next start finishes it', async () => {
    const ids = await write(0, CEILING);
    await evict(ids.slice(0, CEILING / 3));
    await asLeftBy0210();

    const first = await reopen();
    await first.close();
    await first.repaired;
    expect(await raw.hget(`${PREFIX}repair`, 'phase')).not.toBe('done');

    const second = await reopen();
    await second.repaired;
    await second.close();

    expect(await orphans()).toEqual([]);
  });

  /**
   * `clear()` while the repair ran left its progress marker behind: the repair
   * wrote it again after the keys were gone, so a cleared store was not empty.
   */
  it('a clear stops the repair, and leaves nothing behind', { timeout: 10_000 }, async () => {
    const ids = await write(0, CEILING);
    await evict(ids.slice(0, CEILING / 3));
    await asLeftBy0210();

    const upgraded = await reopen();
    await upgraded.clear();
    await upgraded.repaired;
    await upgraded.close();

    expect(await keys()).toEqual([]);
  });

  /**
   * The reference lists an entry's tags one per line, and a tag is data — an
   * event's name, a value a `tags` callback built — so one holding a line
   * break was read back as two tags, and its own index kept the id.
   */
  it('lets go of an id under a tag holding the separator', async () => {
    const [saved] = await storage.saveBatch([entry(0)]);
    const id = saved!.id!;
    await storage.addTags(id, ['ORDER\nPLACED', 'ERROR', '100%']);

    await evict([id]);
    await storage.prune(new Date(Date.now() + 1_000));

    expect(await orphans()).toEqual([]);
  });

  /**
   * Two `addTags` on one entry at once — the collector's tags just after a
   * save, and the N+1 detector's — each read the reference, added its own
   * tag and wrote it back, and one of them lost: on eviction that tag's index
   * kept the id.
   */
  it('keeps every tag of concurrent addTags on one entry in its reference', async () => {
    const [saved] = await storage.saveBatch([entry(0)]);
    const id = saved!.id!;

    await Promise.all(
      Array.from({ length: 40 }, (_, i) => storage.addTags(id, [`TAG-${i}`, 'N+1'])),
    );
    await evict([id]);
    await storage.prune(new Date(Date.now() + 1_000));

    expect(await orphans()).toEqual([]);
    expect((await keys()).filter((key) => key.startsWith('tags:index:'))).toEqual([]);
  });
});
