import { Injectable, OnModuleDestroy } from '@nestjs/common';
import type { ChainableCommander, Redis } from 'ioredis';
import {
  Entry,
  StoredEntry,
  EntryFilter,
  EntryStats,
  ENTRY_TYPES,
  EntryType,
  CursorPaginationParams,
  CursorPaginatedResponse,
  StorageStats,
  MonitoredTag,
  TagWithCount,
} from '../../types';
import { hasFilters, matchesEntryFilters } from './entry-filter';
import { StorageInterface } from './storage.interface';
import { normalizeTag } from './tag-normalization';
import { RedisStorageConfig } from '../../nestlens.config';
import { serializePayload } from './serialize-payload';
import { withDatabase } from './redis-url';
import { InternalLogger } from '../internal-logger';
import { countsOfEveryType } from './type-counts';

/**
 * Redis storage implementation for NestLens.
 * Requires ioredis to be installed.
 * Ideal for production environments with horizontal scaling.
 *
 * Redis Key Structure:
 * - {prefix}entries:{id} - Hash storing entry data
 * - {prefix}entries:all - Sorted set of all entry IDs (score = id)
 * - {prefix}entries:type:{type} - Sorted set of entry IDs by type (score = id)
 * - {prefix}entries:type:request:rest - Sorted set of requests that are not
 *   GraphQL operations (score = id)
 * - {prefix}entries:createdAt - Sorted set of entry IDs by save time, for pruning
 * - {prefix}entries:request:{requestId} - Set of entry IDs for a request
 * - {prefix}entries:sequence - Counter for entry IDs
 * - {prefix}schema - Index layout version, so an upgrade rescores once
 * - {prefix}tags:{entryId} - Set of tags for an entry
 * - {prefix}tags:index:{tag} - Set of entry IDs with this tag
 * - {prefix}tags:names - Set of every tag name written; counts are read from tags:index
 * - {prefix}monitored - Hash of monitored tags
 * - {prefix}monitored:sequence - Counter for monitored tag IDs
 * - {prefix}family:{hash} - Set of entry IDs with this family hash
 * - {prefix}entries:refs - Hash of `{id}:r`, `{id}:f`, `{id}:t`: the request,
 *   family and tags each entry is filed under, so they can be let go of when
 *   the entry's own hash and tag set were evicted
 * - {prefix}repair - Hash of the background reference repair's progress
 *   (`phase`, then `after`, or `pattern` and `cursor`); `phase` is `done`
 *   once it has finished
 */
/**
 * Bumped when the meaning of an index changes, so an existing database is
 * rewritten once rather than read with the wrong assumption.
 *
 *   4  entries scored by id rather than by save time
 *   5  the set of tag names `getAllTags` reads
 *
 * `entries:refs`, added in 0.21.1, is not a schema version: nothing reads an
 * index differently because of it, so it does not hold up startup. The ids an
 * earlier version left behind are let go of by a repair in the background —
 * see {@link RedisStorage.repairReferences}.
 *
 * Five exists because four did not: the tag list moved from a counts hash to a
 * set of names without a bump, so a store written by the version before it
 * skipped the migration and answered with no tags at all — a dashboard whose
 * tag filter was empty while every entry still carried its tags.
 */
const INDEX_SCHEMA_VERSION = '5';

/**
 * Adds tags to an entry's `{id}:t` reference in one step.
 *
 * Read, merged and written back from Node, two `addTags` on one entry — the
 * collector's tags right after a save, and an N+1 tag from the detector —
 * each wrote its own list over the other's, and the tag that lost kept the
 * id in its index once the entry was evicted. A script runs whole, with
 * nothing in between.
 */
const ADD_TAG_REFERENCE = `
local seen, tags = {}, {}
local current = redis.call('HGET', KEYS[1], ARGV[1])
if current then
  for tag in string.gmatch(current, '[^\\n]+') do
    if not seen[tag] then seen[tag] = true; tags[#tags + 1] = tag end
  end
end
for i = 2, #ARGV do
  if not seen[ARGV[i]] then seen[ARGV[i]] = true; tags[#tags + 1] = ARGV[i] end
end
redis.call('HSET', KEYS[1], ARGV[1], table.concat(tags, '\\n'))
return #tags
`;

/** The name {@link ADD_TAG_REFERENCE} is defined under, on each client. */
const ADD_TAG_REFERENCE_COMMAND = 'nestlensAddTagReference';

type TagReferenceWriter = Record<
  typeof ADD_TAG_REFERENCE_COMMAND,
  (key: string, field: string, ...tags: string[]) => unknown
>;

/** The clients {@link ADD_TAG_REFERENCE} has been defined on. */
const withTagReference = new WeakSet<object>();

/**
 * Defines {@link ADD_TAG_REFERENCE} on a client, once: ioredis then sends it
 * as EVALSHA and falls back to EVAL. A pipeline takes the client's commands
 * when it is created, so this comes first.
 */
const defineTagReference = (client: Redis): Redis => {
  if (!withTagReference.has(client)) {
    client.defineCommand(ADD_TAG_REFERENCE_COMMAND, { numberOfKeys: 1, lua: ADD_TAG_REFERENCE });
    withTagReference.add(client);
  }
  return client;
};

/** Queues {@link ADD_TAG_REFERENCE} on a pipeline of a client it is defined on. */
const addTagReference = (
  pipeline: ChainableCommander,
  key: string,
  field: string,
  tags: string[],
): void => {
  (pipeline as unknown as TagReferenceWriter)[ADD_TAG_REFERENCE_COMMAND](
    key,
    field,
    ...tags.map(encodeURIComponent),
  );
};

/** Separates the tags in an entry's `{id}:t` reference. */
const TAG_SEPARATOR = '\n';

/**
 * The tags an `{id}:t` reference names.
 *
 * Each is written URI-encoded, so no tag can hold the separator: a tag is
 * data — an event's name, whatever a `tags` callback built — and one holding a
 * line break was read back as two, leaving its own index holding the id. A
 * value that does not decode is taken as it is.
 */
const tagsInReference = (reference: string | null | undefined): string[] =>
  (reference ? reference.split(TAG_SEPARATOR) : []).map((tag) => {
    try {
      return decodeURIComponent(tag);
    } catch {
      return tag;
    }
  });

/**
 * How many ids one pipeline carries.
 *
 * A pipeline is one round trip whatever its length, but the whole reply is
 * held in memory at both ends, so an unbounded one turns a large prune into a
 * large allocation. Five hundred keeps the reply small while spending one
 * round trip per five hundred entries instead of one per entry.
 */
const PIPELINE_CHUNK = 500;

/**
 * Whether an entry belongs on the Requests page.
 *
 * A GraphQL operation arrives over HTTP, so the request watcher records it as a
 * request as well, flagged; it belongs to the GraphQL page instead. Excluding
 * it after a page of ids had already been read meant a page of fifty came back
 * with however many were left — and the count above the list was of the whole
 * type index, so it disagreed with the list under it. The entries that belong
 * on the page have an index of their own, so paging and counting both read the
 * answer directly.
 */
const isPlainRequest = (entry: Pick<Entry, 'type' | 'payload'>): boolean =>
  entry.type === 'request' && (entry.payload as { isGraphQL?: boolean })?.isGraphQL !== true;

/**
 * What a `RedisStorage` is built with: the `storage.redis` settings, and the
 * ceiling, which NestLens takes from `storage.maxEntries` because it is one
 * setting for every driver. Only someone constructing the storage by hand —
 * for a `STORAGE` provider of their own — passes `maxEntries` here.
 */
export interface RedisStorageOptions extends RedisStorageConfig {
  /** The most entries to keep. Default: 10000; `0` keeps everything. */
  maxEntries?: number;
}

/** Splits ids into pipeline-sized runs. */
const inChunks = <T>(items: T[], size = PIPELINE_CHUNK): T[][] => {
  const chunks: T[][] = [];
  for (let i = 0; i < items.length; i += size) {
    chunks.push(items.slice(i, i + size));
  }
  return chunks;
};

@Injectable()
export class RedisStorage implements StorageInterface, OnModuleDestroy {
  private readonly logger = new InternalLogger(RedisStorage.name);
  private client: Redis | null = null;
  /** Set by `close()`, and never unset: a closed storage stays closed. */
  private closed = false;
  private readonly keyPrefix: string;
  /**
   * The most entries to keep, or `0` to keep everything.
   *
   * Age was the only bound this driver had, and Redis holds everything in
   * memory: a busy application filled the instance long before anything
   * reached `pruning.maxAge`.
   */
  private readonly maxEntries: number;
  /** Saves since the ceiling was last checked. See `enforceEntryLimit`. */
  private sinceLimitCheck = 0;
  private static readonly LIMIT_CHECK_EVERY = 100;
  /**
   * How many saves pass between limit checks, for this store's cap.
   *
   * The amortisation overshoots by up to a hundred entries, which is nothing
   * against the ten thousand of the default and everything against a small cap
   * set on purpose. Checking at whichever is smaller keeps the store within
   * twice what was asked for.
   */
  private readonly limitCheckEvery: number;
  private readonly config: RedisStorageConfig;
  private repair: Promise<void> = Promise.resolve();
  private initializing: Promise<void> | undefined;
  /** Set by a full `clear()`: there is nothing left to repair. */
  private repairStopped = false;

  constructor(config: RedisStorageOptions = {}) {
    this.config = config;
    this.keyPrefix = config.keyPrefix ?? 'nestlens:';
    this.maxEntries = Math.max(0, config.maxEntries ?? 10_000);
    this.limitCheckEvery = Math.max(1, Math.min(RedisStorage.LIMIT_CHECK_EVERY, this.maxEntries));
  }

  /**
   * Builds a Redis key with the configured prefix
   */
  private key(...parts: string[]): string {
    return this.keyPrefix + parts.join(':');
  }

  /**
   * Lazily loads ioredis and creates a client
   */
  private async loadRedisClient(): Promise<Redis> {
    try {
      // Dynamic import - ioredis is an optional peer dependency
      const { default: RedisClient } = await import('ioredis');

      const commandTimeout = this.config.commandTimeout ?? 5000;

      const client = this.config.url
        ? new RedisClient(withDatabase(this.config.url, this.config.db), { commandTimeout })
        : new RedisClient({
            host: this.config.host ?? 'localhost',
            port: this.config.port ?? 6379,
            password: this.config.password,
            db: this.config.db ?? 0,
            commandTimeout,
          });

      return this.quieten(client);
    } catch (error) {
      // The message only fits a missing package, but this catch also covers a
      // failed connection or a bad option — reporting those as "install
      // ioredis" sends people looking in the wrong place entirely.
      const reason = error instanceof Error ? error.message : String(error);
      const missingModule = reason.includes('Cannot find module');

      throw new Error(
        missingModule
          ? 'ioredis is required for Redis storage. Install it with: npm install ioredis'
          : `Failed to initialize Redis storage: ${reason}`,
      );
    }
  }

  /**
   * Stops ioredis writing into the host application's logs.
   *
   * With no `error` listener, ioredis prints
   * `[ioredis] Unhandled error event: Error: connect ECONNREFUSED …` on every
   * reconnection attempt, forever. So a Redis that goes down does not degrade
   * NestLens quietly — it floods the logs of the application NestLens is
   * supposed to be helping somebody read.
   *
   * Reported once and then counted: the first failure is the news, and the
   * hundredth is the same news. The count goes out when the connection comes
   * back, because "it was down for 4,812 attempts" is worth knowing.
   */
  private quieten(client: Redis): Redis {
    let suppressed = 0;

    client.on('error', (error: Error) => {
      if (suppressed === 0) {
        this.logger.warn(
          `Redis connection error: ${error.message}. ` +
            'Entries are not being stored; further errors will be counted rather than logged.',
        );
      }

      suppressed += 1;
    });

    client.on('ready', () => {
      if (suppressed > 0) {
        this.logger.log(`Redis connection restored after ${suppressed} failed attempts`);
        suppressed = 0;
      }
    });

    return client;
  }

  private getClient(): Redis {
    if (!this.client) {
      throw new Error('Redis client not initialized. Call initialize() first.');
    }
    return this.client;
  }

  async initialize(): Promise<void> {
    // Once. A second call replaced the client and left the first one open — a
    // socket nothing would close, and a process that then never ended.
    if (this.initializing) return this.initializing;
    this.initializing = this.connect();
    return this.initializing;
  }

  private async connect(): Promise<void> {
    const client = await this.loadRedisClient();

    // Closed while this was still running, which is what happens when a caller
    // gives up on an unreachable server and shuts down: `close()` had nothing
    // to close yet, and the client created here afterwards was never closed —
    // a socket retrying for as long as the process lives, and a process that
    // therefore never ends. An application that stops while its Redis is
    // unreachable has to stop.
    if (this.closed) {
      client.disconnect();
      return;
    }

    this.client = client;

    // ioredis connects in the background, so this is the first command anything
    // sends — and the first chance for an unreachable Redis to throw. NestLens
    // is a debugging tool: it does not get to stop the application it is
    // watching from starting. The rescore is retried on the next boot.
    let reachable = false;
    try {
      await this.migrateIndexScores();
      reachable = true;
    } catch (error) {
      const reason = error instanceof Error ? error.message : String(error);
      this.logger.warn(`Could not prepare the entry indexes: ${reason}`);
    }

    // Asked only of a server that answered: one that did not would spend
    // another command timeout of the application's startup saying nothing.
    if (reachable) await this.warnAboutEviction(client);

    // And again, because the awaits above are the long ones: a five-second
    // command timeout is five seconds in which a shutdown can arrive.
    if (this.closed) {
      client.disconnect();
      this.client = null;
      return;
    }

    this.logger.log('Redis storage initialized');

    // Not awaited: the application is served while it runs. Reads already
    // skip an id whose entry is gone, so all the repair changes is how soon
    // the counts and the sets stop including them.
    if (reachable) {
      this.repair = this.repairReferences(client).catch((error: unknown) => {
        if (this.closed || this.repairStopped) return;
        const reason = error instanceof Error ? error.message : String(error);
        this.logger.warn(`Could not finish repairing the entry references: ${reason}`);
      });
    }
  }

  /** The background repair started by `initialize()`; settled once it has stopped. */
  get repaired(): Promise<void> {
    return this.repair;
  }

  /**
   * Says so when the server evicts keys that have no expiry.
   *
   * Under an `allkeys-*` policy an instance over `maxmemory` evicts whatever
   * the policy picks, and NestLens's keys carry no TTL: an entry's hash is
   * read once, when it is listed, which makes it the first thing LRU takes.
   * The dashboard then lists less than it counts, and `storage.maxEntries`
   * stops being what bounds the store — the memory limit is, silently. Seen
   * on a 128 MB `allkeys-lru` instance holding `maxEntries: 100_000` of
   * entries measured at 3.7 to 6.2 KB, which is five hundred megabytes.
   *
   * `volatile-*` policies evict only keys with a TTL, so they never touch an
   * entry; under them, as under `noeviction`, a full instance refuses the
   * write instead, and the collector says so. `CONFIG` is disabled on many
   * managed services, and then there is nothing to say.
   */
  private async warnAboutEviction(client: Pick<Redis, 'config'>): Promise<void> {
    let policy: string | undefined;
    let maxmemory = 0;
    try {
      [, policy] = (await client.config('GET', 'maxmemory-policy')) as string[];
      maxmemory = Number(((await client.config('GET', 'maxmemory')) as string[])[1] ?? 0);
    } catch {
      return;
    }

    if (!policy?.startsWith('allkeys-')) return;

    const limit = maxmemory > 0 ? ` at ${Math.round(maxmemory / 1024 / 1024)} MB` : '';
    this.logger.warn(
      `This Redis evicts keys without an expiry when it is full (maxmemory-policy ${policy}${limit}), ` +
        "and NestLens's entries are such keys: evicted ones vanish from the dashboard and " +
        'storage.maxEntries no longer bounds what is kept — the memory limit does. Give NestLens ' +
        'an instance with maxmemory-policy noeviction or a volatile-* policy, or keep ' +
        'storage.maxEntries small enough to fit in maxmemory.',
    );
  }

  /**
   * Rescores an index written by an earlier version.
   *
   * Entries used to be scored by their save time, which put a millisecond clock
   * where the cursor expects a sequence number. Left alone after an upgrade, the
   * old members would keep their huge timestamp scores and sort above every new
   * entry — so the listing would open on yesterday's data and paging would
   * misbehave around the boundary.
   *
   * The ids are already there as members, so the scores can simply be rewritten
   * and the time index rebuilt from each entry's own `createdAt`. Nothing is
   * deleted: an upgrade keeps whatever the application had recorded.
   */
  private async migrateIndexScores(): Promise<void> {
    const client = this.getClient();
    const schemaKey = this.key('schema');

    // At or past it: a 0.21.1 pre-release wrote `6` for what is now the
    // background repair, and rewriting such a store would gain nothing.
    if (Number(await client.get(schemaKey)) >= Number(INDEX_SCHEMA_VERSION)) {
      return;
    }

    const ids = await client.zrange(this.key('entries', 'all'), 0, -1);
    let rescored = 0;

    // Chunked: reading every entry ever stored into one reply is an allocation
    // that grows with the store, on the path an application takes to start.
    for (const chunk of inChunks(ids)) {
      const reader = client.pipeline();
      for (const id of chunk) {
        reader.hgetall(this.key('entries', id));
      }
      const hashes = (await reader.exec()) ?? [];

      const writer = client.pipeline();

      chunk.forEach((id, index) => {
        const [error, value] = hashes[index] ?? [];
        const hash = error ? undefined : (value as Record<string, string> | undefined);
        if (!hash?.type) {
          return;
        }

        writer.zadd(this.key('entries', 'all'), Number(id), id);
        writer.zadd(this.key('entries', 'type', hash.type), Number(id), id);

        const createdAt = Date.parse(hash.createdAt ?? '');
        writer.zadd(
          this.key('entries', 'createdAt'),
          Number.isNaN(createdAt) ? Number(id) : createdAt,
          id,
        );

        // The flag was only ever kept inside the payload, so entries stored
        // before this version have to be read once to build the index the
        // Requests page now pages and counts against.
        if (hash.type === 'request' && !this.wasGraphQL(hash.payload)) {
          writer.zadd(this.key('entries', 'type', 'request', 'rest'), Number(id), id);
        }

        rescored += 1;
      });

      await writer.exec();
    }

    if (rescored > 0) {
      this.logger.log(`Rescored ${rescored} entries onto the sequence index`);
    }

    await this.rebuildTagNames();

    await client.set(schemaKey, INDEX_SCHEMA_VERSION);
  }

  /**
   * Gives every entry its `entries:refs`, and takes the id of every entry
   * that is gone out of every structure that holds one.
   *
   * What an earlier version left: no references, so an evicted entry's
   * request, family and tag sets could not be found from its id and kept it —
   * on CekuApp's staging, 118 MB of them. Done once per store, in the
   * background: inside `initialize()` it held a 100,000-entry store's startup
   * for 15 s on loopback, and since the schema was written only at the end, a
   * start killed by a health probe before then did it all again, every time.
   *
   * Resumable: progress is written to `{prefix}repair` after every batch —
   * the last entry id read, then which kind of set and the SCAN cursor — so a
   * restart carries on where the last one stopped. Bounded: five hundred
   * entries, or one SCAN page of sets with their members checked in two
   * pipelines, per step. It stops between steps once the storage is closed.
   */
  private async repairReferences(client: Redis): Promise<void> {
    defineTagReference(client);
    const marker = this.key('repair');
    const progress = await client.hgetall(marker);
    if (progress.phase === 'done') return;

    let released = 0;

    if (progress.phase !== 'sets') {
      let after = Number(progress.after ?? 0) || 0;
      for (;;) {
        if (this.closed || this.repairStopped) return;
        const ids = await client.zrangebyscore(
          this.key('entries', 'all'),
          `(${after}`,
          '+inf',
          'LIMIT',
          0,
          PIPELINE_CHUNK,
        );
        if (ids.length === 0) break;

        const reader = client.pipeline();
        for (const id of ids) {
          reader.hmget(this.key('entries', id), 'type', 'requestId', 'familyHash');
          reader.smembers(this.key('tags', id));
        }
        const read = (await reader.exec()) ?? [];

        const gone: string[] = [];
        const writer = client.pipeline();
        ids.forEach((id, index) => {
          const [error, fields] = read[index * 2] ?? [];
          const [tagError, tags] = read[index * 2 + 1] ?? [];
          if (error) return;
          const [type, requestId, familyHash] = (fields as (string | null)[]) ?? [];
          if (!type) {
            gone.push(id);
            return;
          }
          if (requestId) writer.hset(this.refsKey(), `${id}:r`, requestId);
          if (familyHash) writer.hset(this.refsKey(), `${id}:f`, familyHash);
          const tagList = tagError ? [] : ((tags as string[] | undefined) ?? []);
          if (tagList.length > 0) {
            addTagReference(writer, this.refsKey(), `${id}:t`, tagList);
          }
        });
        await writer.exec();
        await this.deleteEntries(gone);
        released += gone.length;

        after = Number(ids[ids.length - 1]);
        await client.hset(marker, 'phase', 'entries', 'after', String(after));
      }
    }

    const patterns = [
      this.key('entries', 'request', '*'),
      this.key('family', '*'),
      this.key('tags', 'index', '*'),
    ];
    let pattern = progress.phase === 'sets' ? Number(progress.pattern ?? 0) || 0 : 0;
    let cursor = progress.phase === 'sets' ? (progress.cursor ?? '0') : '0';

    for (; pattern < patterns.length; pattern += 1, cursor = '0') {
      do {
        if (this.closed || this.repairStopped) return;
        const [next, keys] = await client.scan(cursor, 'MATCH', patterns[pattern], 'COUNT', 500);
        cursor = next;
        released += await this.releaseGoneMembers(client, keys);
        await client.hset(marker, 'phase', 'sets', 'pattern', String(pattern), 'cursor', cursor);
      } while (cursor !== '0');
    }

    await client.hset(marker, 'phase', 'done');
    if (released > 0) {
      this.logger.log(`Let go of ${released} ids of entries that were gone`);
    }
  }

  /** Removes from each set the ids whose entry is gone: two pipelines for the page. */
  private async releaseGoneMembers(client: Redis, keys: string[]): Promise<number> {
    if (keys.length === 0) return 0;

    const reader = client.pipeline();
    for (const key of keys) reader.smembers(key);
    const members = ((await reader.exec()) ?? []).map(([error, value]) =>
      error ? [] : ((value as string[] | undefined) ?? []),
    );

    const unique = [...new Set(members.flat())];
    const present = new Set<string>();
    for (const chunk of inChunks(unique, PIPELINE_CHUNK * 4)) {
      const checks = client.pipeline();
      for (const id of chunk) checks.exists(this.key('entries', id));
      const replies = (await checks.exec()) ?? [];
      chunk.forEach((id, index) => {
        const [error, found] = replies[index] ?? [];
        if (error || Number(found) !== 0) present.add(id);
      });
    }

    let released = 0;
    const writer = client.pipeline();
    keys.forEach((key, index) => {
      const gone = (members[index] ?? []).filter((id) => !present.has(id));
      if (gone.length === 0) return;
      writer.srem(key, ...gone);
      released += gone.length;
    });
    await writer.exec();
    return released;
  }

  /**
   * Rebuilds the set of tag names from the indexes that already exist.
   *
   * A tag is in use when something has its index set, which is what the tag
   * list is derived from; the set of names is only how they are enumerated
   * without scanning the keyspace on every read.
   */
  private async rebuildTagNames(): Promise<void> {
    const client = this.getClient();
    const prefix = this.key('tags', 'index', '');
    const names: string[] = [];
    let cursor = '0';

    do {
      const [next, keys] = await client.scan(cursor, 'MATCH', `${prefix}*`, 'COUNT', 500);
      cursor = next;

      for (const key of keys) {
        const name = key.slice(prefix.length);
        if (name.length > 0) names.push(name);
      }
    } while (cursor !== '0');

    for (const chunk of inChunks(names)) {
      await client.sadd(this.key('tags', 'names'), ...chunk);
    }

    if (names.length > 0) {
      this.logger.log(`Rebuilt the tag list from ${names.length} tag(s) already stored`);
    }
  }

  /** Reads the GraphQL flag out of a stored payload, which may be anything. */
  private wasGraphQL(payload: string | undefined): boolean {
    if (!payload) return false;
    try {
      return (JSON.parse(payload) as { isGraphQL?: boolean })?.isGraphQL === true;
    } catch {
      return false;
    }
  }

  // ==================== Core CRUD Operations ====================

  async save(entry: Entry): Promise<Entry> {
    const client = this.getClient();

    const id = await client.incr(this.key('entries', 'sequence'));
    // The collector stamps an entry when the thing happened; the buffer holds
    // it for up to a second, so stamping it here recorded the flush instead.
    const createdAt = entry.createdAt ?? new Date().toISOString();
    // The index pruning asks its time question of, from the same stamp the
    // entry carries — otherwise an entry that happened before a flush was
    // pruned as though it had happened at the flush.
    const timestamp = Date.parse(createdAt);

    const savedEntry: Entry = {
      ...entry,
      id,
      createdAt,
    };

    // One pipeline rather than five awaits. Every write below is independent of
    // the others' replies, and `save` is what the exception filter calls
    // directly — six sequential round trips cost 15 ms per entry against a
    // Redis one millisecond away, where the whole set costs one.
    const writes = client.pipeline();

    writes.hset(
      this.key('entries', String(id)),
      'id',
      String(id),
      'type',
      entry.type,
      'requestId',
      entry.requestId ?? '',
      'payload',
      serializePayload(entry.payload),
      'createdAt',
      createdAt,
      'familyHash',
      entry.familyHash ?? '',
      'resolvedAt',
      entry.resolvedAt ?? '',
    );

    // Scored by id, not by time: the id is what a cursor carries, and it is
    // unique. Scoring by timestamp made `beforeSequence` compare an id against a
    // millisecond clock — every page after the first came back empty — and gave
    // entries saved in the same millisecond equal scores, so an exclusive range
    // would have skipped them.
    writes.zadd(this.key('entries', 'all'), id, String(id));
    writes.zadd(this.key('entries', 'type', entry.type), id, String(id));
    // Pruning is the one thing that genuinely asks a time question.
    writes.zadd(this.key('entries', 'createdAt'), timestamp, String(id));

    // Add to request index if applicable
    if (entry.requestId) {
      writes.sadd(this.key('entries', 'request', entry.requestId), String(id));
      writes.hset(this.refsKey(), `${id}:r`, entry.requestId);
    }
    if (entry.familyHash) {
      writes.hset(this.refsKey(), `${id}:f`, entry.familyHash);
    }

    if (isPlainRequest(entry)) {
      writes.zadd(this.key('entries', 'type', 'request', 'rest'), id, String(id));
    }

    await writes.exec();
    await this.enforceEntryLimit(1);

    return savedEntry;
  }

  async saveBatch(entries: Entry[]): Promise<Entry[]> {
    if (entries.length === 0) return [];

    const client = this.getClient();
    const pipeline = client.pipeline();
    const results: Entry[] = [];

    // Pre-fetch IDs
    const startId = await client.incrby(this.key('entries', 'sequence'), entries.length);
    for (let i = 0; i < entries.length; i++) {
      const entry = entries[i];
      const id = startId - entries.length + 1 + i;
      const createdAt = entry.createdAt ?? new Date().toISOString();

      const savedEntry: Entry = { ...entry, id, createdAt };
      results.push(savedEntry);

      pipeline.hset(
        this.key('entries', String(id)),
        'id',
        String(id),
        'type',
        entry.type,
        'requestId',
        entry.requestId ?? '',
        'payload',
        serializePayload(entry.payload),
        'createdAt',
        createdAt,
        'familyHash',
        entry.familyHash ?? '',
        'resolvedAt',
        entry.resolvedAt ?? '',
      );

      pipeline.zadd(this.key('entries', 'all'), id, String(id));
      pipeline.zadd(this.key('entries', 'type', entry.type), id, String(id));
      // From the entry's own stamp. `+ i` keeps two entries of the same
      // millisecond apart, which the score has to do to be a total order.
      pipeline.zadd(this.key('entries', 'createdAt'), Date.parse(createdAt) + i, String(id));

      if (entry.requestId) {
        pipeline.sadd(this.key('entries', 'request', entry.requestId), String(id));
        pipeline.hset(this.refsKey(), `${id}:r`, entry.requestId);
      }
      if (entry.familyHash) {
        pipeline.hset(this.refsKey(), `${id}:f`, entry.familyHash);
      }

      if (isPlainRequest(entry)) {
        pipeline.zadd(this.key('entries', 'type', 'request', 'rest'), id, String(id));
      }
    }

    await pipeline.exec();
    await this.enforceEntryLimit(entries.length);

    return results;
  }

  /**
   * Keeps the newest `maxEntries` and deletes the rest.
   *
   * `zcard` is O(1) and the oldest ids come straight off the front of the same
   * sorted set, so the cost is one command plus whatever is actually over the
   * line. Amortised anyway: checking on every write would be a round trip per
   * entry, and overshooting by up to a hundred out of thousands is not worth
   * one.
   */
  private async enforceEntryLimit(saved: number): Promise<void> {
    if (this.maxEntries <= 0) return;

    this.sinceLimitCheck += saved;
    if (this.sinceLimitCheck < this.limitCheckEvery) return;
    this.sinceLimitCheck = 0;

    const client = this.getClient();
    const total = await client.zcard(this.key('entries', 'all'));
    const overflow = total - this.maxEntries;

    if (overflow <= 0) return;

    const oldest = await client.zrange(this.key('entries', 'all'), 0, overflow - 1);
    await this.deleteEntries(oldest);
  }

  async find(filter: EntryFilter): Promise<Entry[]> {
    const client = this.getClient();

    let ids: string[];

    if (filter.requestId) {
      ids = await client.smembers(this.key('entries', 'request', filter.requestId));
    } else {
      // Through `indexFor`, so a page of requests is a page of the entries the
      // Requests page lists. Reading the type index and dropping the GraphQL
      // operations afterwards returned however many of the fifty were left.
      const start = filter.offset ?? 0;
      const end = start + (filter.limit ?? 100) - 1;
      ids = await client.zrevrange(this.indexFor(filter.type), start, end);
    }

    if (ids.length === 0) return [];

    const entries = await this.fetchEntriesByIds(ids);

    // Apply date filters
    let filtered = entries;
    if (filter.from) {
      const fromTime = filter.from.getTime();
      filtered = filtered.filter((e) => new Date(e.createdAt).getTime() >= fromTime);
    }
    if (filter.to) {
      const toTime = filter.to.getTime();
      filtered = filtered.filter((e) => new Date(e.createdAt).getTime() <= toTime);
    }

    return this.hydrateEntriesWithTags(filtered);
  }

  async findWithCursor(
    type: EntryType | undefined,
    params: CursorPaginationParams,
  ): Promise<CursorPaginatedResponse<Entry>> {
    const indexKey = this.indexFor(type);

    return hasFilters(params.filters)
      ? this.findFiltered(indexKey, params)
      : this.findPage(indexKey, params);
  }

  /**
   * A page with no filter on it: one ranged read of the index.
   *
   * The common case, and the one the live tail polls, so it stays proportional
   * to the page rather than to the store.
   */
  private async findPage(
    indexKey: string,
    params: CursorPaginationParams,
  ): Promise<CursorPaginatedResponse<Entry>> {
    const client = this.getClient();
    const limit = params.limit ?? 50;

    let ids = await this.readIds(indexKey, params, limit + 1);

    const hasMore = ids.length > limit;
    if (hasMore) ids = ids.slice(0, limit);

    if (params.afterSequence !== undefined) {
      ids.reverse();
    }

    const entries = await this.hydrateEntriesWithTags(await this.fetchEntriesByIds(ids));
    const total = await client.zcard(indexKey);

    return this.pageOf(entries, hasMore, total);
  }

  /**
   * A page with a filter on it.
   *
   * The filter used to be applied to the page after it had been read, so it
   * removed rows from the fifty that happened to be newest instead of choosing
   * fifty from the rows that match. Anything whose matches were not in the
   * newest page came back empty — measured at 0 rows where the other two
   * backends returned 5 — and `total` counted the whole index, so the heading
   * said 205 above an empty list.
   *
   * Both numbers need the same walk, so one pass does both: it reads the index
   * in chunks from the cursor outwards, keeps the first `limit` matches and
   * counts the rest. That is proportional to the store, which is what the other
   * two backends also pay for a filtered view — `countWithFilters` scans in
   * memory, and SQLite counts with a `WHERE`. Only here does the walk cross a
   * network, so it goes out in pipelines rather than one command at a time.
   */
  private async findFiltered(
    indexKey: string,
    params: CursorPaginationParams,
  ): Promise<CursorPaginatedResponse<Entry>> {
    const limit = params.limit ?? 50;
    const ascending = params.afterSequence !== undefined;

    const candidates = await this.readIds(indexKey, params);
    const matches: StoredEntry[] = [];
    let total = 0;

    // Only three filters read an entry's tags. Reading them for every candidate
    // is a second command per entry across the network, spent on rows that are
    // about to be discarded: measured at 115ms for a status filter over ten
    // thousand entries against 24ms without.
    const walkNeedsTags =
      Boolean(params.filters?.tags?.length) ||
      Boolean(params.filters?.search) ||
      params.filters?.nPlusOne !== undefined;

    for (const chunk of inChunks(candidates)) {
      const fetched = await this.fetchEntriesByIds(chunk);
      const entries = walkNeedsTags ? await this.hydrateEntriesWithTags(fetched) : fetched;

      for (const entry of entries) {
        if (!matchesEntryFilters(entry, params.filters)) continue;
        total += 1;
        if (matches.length < limit + 1) matches.push(entry);
      }
    }

    const hasMore = matches.length > limit;
    const page = matches.slice(0, limit);

    if (ascending) page.reverse();

    // The page carries its tags either way; only the walk skipped them.
    return this.pageOf(
      walkNeedsTags ? page : await this.hydrateEntriesWithTags(page),
      hasMore,
      total,
    );
  }

  /**
   * The ids the cursor selects, newest first unless it asks for what is newer.
   *
   * `count` bounds the read where the caller only needs a page; a filtered walk
   * leaves it out, because it cannot know how far it has to go.
   */
  private async readIds(
    indexKey: string,
    params: CursorPaginationParams,
    count?: number,
  ): Promise<string[]> {
    const client = this.getClient();
    const window: [string, string, string] | [] =
      count === undefined ? [] : ['LIMIT', '0', String(count)];

    if (params.beforeSequence !== undefined) {
      return client.zrevrangebyscore(
        indexKey,
        `(${params.beforeSequence}`,
        '-inf',
        ...(window as ['LIMIT', string, string]),
      );
    }

    if (params.afterSequence !== undefined) {
      return client.zrangebyscore(
        indexKey,
        `(${params.afterSequence}`,
        '+inf',
        ...(window as ['LIMIT', string, string]),
      );
    }

    return count === undefined
      ? client.zrevrange(indexKey, 0, -1)
      : client.zrevrange(indexKey, 0, count - 1);
  }

  private pageOf(
    entries: StoredEntry[],
    hasMore: boolean,
    total: number,
  ): CursorPaginatedResponse<Entry> {
    return {
      data: entries,
      meta: {
        hasMore,
        oldestSequence: entries.length > 0 ? entries[entries.length - 1].id : null,
        newestSequence: entries.length > 0 ? entries[0].id : null,
        total,
      },
    };
  }

  async findById(id: number): Promise<Entry | null> {
    const client = this.getClient();
    const hash = await client.hgetall(this.key('entries', String(id)));

    if (!hash?.id) return null;

    const entry = this.hashToEntry(hash);
    if (!entry) return null;

    const [hydrated] = await this.hydrateEntriesWithTags([entry]);
    return hydrated;
  }

  async count(type?: EntryType): Promise<number> {
    const client = this.getClient();

    if (!type) {
      return client.zcard(this.key('entries', 'all'));
    }

    // A GraphQL operation arrives over HTTP, so the request watcher records it
    // as a request too, flagged. It belongs to the GraphQL page and not to the
    // Requests page, and `find` and `findWithCursor` have excluded it here for
    // some time — this did not, so the badge above the list disagreed with the
    // list under it.
    if (type !== 'request') {
      return client.zcard(this.key('entries', 'type', type));
    }

    // The index the Requests page pages against, so the badge cannot disagree
    // with the list under it. This used to read the payload of every request
    // entry ever recorded and parse each one — a reply that grew with the
    // store, for a number the dashboard polls.
    return client.zcard(this.indexFor('request'));
  }

  /**
   * The sorted set a type is listed and counted from.
   *
   * Requests have two: the type index, which includes the GraphQL operations
   * the request watcher also records, and the one the Requests page means.
   */
  private indexFor(type?: EntryType): string {
    if (!type) return this.key('entries', 'all');
    if (type === 'request') return this.key('entries', 'type', 'request', 'rest');
    return this.key('entries', 'type', type);
  }

  /**
   * Removes everything NestLens has stored.
   *
   * Scanned rather than listed. `KEYS` walks the entire keyspace in one
   * uninterruptible step, so on a Redis shared with the application — the
   * ordinary arrangement — a reader pressing Clear stalled every other client
   * for as long as the walk took. This is reachable from the dashboard, so it
   * must not be able to do that. `SCAN` gives the server its loop back between
   * batches, and the deletes go out in pipelines rather than as one `DEL` with
   * a million arguments.
   */
  async clear(type?: EntryType): Promise<number> {
    if (type) {
      // Every id of that type, whatever its age and whether or not a monitored
      // tag protects it from *pruning*: this is somebody deleting, not the
      // timer tidying.
      const ids = await this.getClient().zrange(this.key('entries', 'type', type), 0, -1);

      await this.deleteEntries(ids);
      this.logger.log(`Cleared ${ids.length} ${type} entries`);

      return ids.length;
    }

    // A repair still running would write its progress back after the keys
    // are gone, so a cleared store was not empty. Its steps are short, and an
    // empty store has nothing to repair.
    this.repairStopped = true;
    await this.repair;

    const client = this.getClient();
    let cursor = '0';
    let removed = 0;
    const total = await client.zcard(this.key('entries', 'all'));

    do {
      const [next, keys] = await client.scan(cursor, 'MATCH', `${this.keyPrefix}*`, 'COUNT', 500);
      cursor = next;

      if (keys.length > 0) {
        const deletes = client.pipeline();
        for (const key of keys) {
          deletes.del(key);
        }
        await deletes.exec();
        removed += keys.length;
      }
    } while (cursor !== '0');

    this.logger.log(`Storage cleared (${removed} keys)`);

    return total;
  }

  /**
   * Closes the connection, whether or not there ever was one.
   *
   * `quit()` sends a command and waits for the answer, so against a server
   * that never accepted the connection it waited out `commandTimeout` and then
   * *rejected* — from `onModuleDestroy`, where nothing catches it. Shutting
   * down an application whose Redis was unreachable ended the process on an
   * unhandled rejection, which is the one thing a debugging tool must never do
   * to the thing it is watching.
   *
   * `disconnect()` closes the socket without asking, which is the only thing
   * left to do when there is nobody to ask — and asking a client that is not
   * ready costs the whole command timeout before it fails, five seconds of a
   * shutdown for a question that cannot be answered.
   */
  async close(): Promise<void> {
    // Set before anything is awaited, so an `initialize()` still in flight
    // finds it and closes what it created rather than leaving it connected.
    this.closed = true;

    const client = this.client;
    this.client = null;

    if (!client) {
      this.logger.log('Redis storage closed');
      return;
    }

    if (client.status === 'ready') {
      try {
        await client.quit();
      } catch {
        client.disconnect();
      }
    } else {
      client.disconnect();
    }

    this.logger.log('Redis storage closed');
  }

  // ==================== Statistics ====================

  /**
   * How many entries each type holds, in one round trip.
   *
   * Eighteen sequential `zcard` calls were 50 ms of a dashboard refresh against
   * a Redis one millisecond away, for eighteen numbers that do not depend on
   * each other.
   */
  private async countByType(
    types: EntryType[],
  ): Promise<{ byType: Record<EntryType, number>; total: number }> {
    const reader = this.getClient().pipeline();
    for (const type of types) {
      reader.zcard(this.key('entries', 'type', type));
    }

    const results = (await reader.exec()) ?? [];
    const byType = countsOfEveryType();
    let total = 0;

    types.forEach((type, index) => {
      const [error, value] = results[index] ?? [];
      const count = error ? 0 : Number(value ?? 0);
      if (count > 0) {
        byType[type] = count;
        total += count;
      }
    });

    return { byType, total };
  }

  async getLatestSequence(type?: EntryType): Promise<number | null> {
    const client = this.getClient();
    const key = type ? this.key('entries', 'type', type) : this.key('entries', 'all');

    const result = await client.zrevrange(key, 0, 0);
    return result.length > 0 ? parseInt(result[0], 10) : null;
  }

  async hasEntriesAfter(sequence: number, type?: EntryType): Promise<number> {
    const client = this.getClient();
    const key = type ? this.key('entries', 'type', type) : this.key('entries', 'all');
    return client.zcount(key, `(${sequence}`, '+inf');
  }

  async getStats(): Promise<EntryStats> {
    // Every type there is, from the one list that defines them. Written out
    // here, this fell one behind the union — `graphql` was missing, so those
    // entries were invisible to stats however many the store held.
    const { byType, total } = await this.countByType([...ENTRY_TYPES]);

    const [unresolvedExceptions, slowQueries, avgResponseTime] = await Promise.all([
      this.countUnresolvedExceptions(),
      this.countSlowQueries(),
      this.averageRequestDuration(),
    ]);

    return {
      total,
      byType,
      avgResponseTime,
      slowQueries,
      exceptions: byType.exception || 0,
      unresolvedExceptions,
    };
  }

  /**
   * The three figures the dashboard puts at the top of its first page.
   *
   * They were `0`, `0` and `undefined` here, under a comment saying that
   * working them out would mean reading entries. So a deployment on Redis —
   * the driver the documentation recommends for production — opened on
   * *no unresolved exceptions*, *no slow queries* and no latency at all, next
   * to a list of the exceptions it had just recorded.
   *
   * They are read the way the other two drivers read them, and cost what that
   * costs: measured at 25ms against ten thousand entries, once every thirty
   * seconds, and only while somebody has the dashboard open.
   */
  private async countUnresolvedExceptions(): Promise<number> {
    const client = this.getClient();
    const ids = await client.zrange(this.key('entries', 'type', 'exception'), 0, -1);
    let unresolved = 0;

    for (const chunk of inChunks(ids)) {
      const reader = client.pipeline();
      // Kept as a field of its own, so this never reads a payload.
      for (const id of chunk) reader.hget(this.key('entries', id), 'resolvedAt');

      for (const [error, value] of (await reader.exec()) ?? []) {
        if (!error && !value) unresolved += 1;
      }
    }

    return unresolved;
  }

  private async countSlowQueries(): Promise<number> {
    let slow = 0;

    await this.eachPayload('query', (payload) => {
      if ((payload as { slow?: boolean }).slow === true) slow += 1;
    });

    return slow;
  }

  private async averageRequestDuration(): Promise<number | undefined> {
    let total = 0;
    let counted = 0;

    await this.eachPayload('request', (payload) => {
      const duration = (payload as { duration?: number }).duration;
      if (typeof duration === 'number') {
        total += duration;
        counted += 1;
      }
    });

    return counted > 0 ? total / counted : undefined;
  }

  /** Reads every stored payload of one type, a pipeline at a time. */
  private async eachPayload(type: EntryType, read: (payload: unknown) => void): Promise<void> {
    const client = this.getClient();
    const ids = await client.zrange(this.key('entries', 'type', type), 0, -1);

    for (const chunk of inChunks(ids)) {
      const reader = client.pipeline();
      for (const id of chunk) reader.hget(this.key('entries', id), 'payload');

      for (const [error, value] of (await reader.exec()) ?? []) {
        if (error || typeof value !== 'string') continue;

        try {
          read(JSON.parse(value));
        } catch {
          // A payload that cannot be parsed is one entry missing from a
          // figure, not a reason for the figure to fail.
        }
      }
    }
  }

  async getStorageStats(): Promise<StorageStats> {
    const client = this.getClient();

    // The same one list, for the same reason: written out here, this was the
    // second place `graphql` was missing from.
    const { byType, total } = await this.countByType([...ENTRY_TYPES]);

    const [oldest, newest] = await client
      .pipeline()
      .zrange(this.key('entries', 'all'), 0, 0)
      .zrevrange(this.key('entries', 'all'), 0, 0)
      .exec()
      .then((results) => (results ?? []).map(([, value]) => (value as string[]) ?? []));

    const ends = client.pipeline();
    if (oldest.length > 0) ends.hget(this.key('entries', oldest[0]), 'createdAt');
    if (newest.length > 0) ends.hget(this.key('entries', newest[0]), 'createdAt');
    const stamps = (await ends.exec()) ?? [];

    const oldestEntry = oldest.length > 0 ? ((stamps[0]?.[1] as string) ?? null) : null;
    const newestEntry =
      newest.length > 0 ? ((stamps[oldest.length > 0 ? 1 : 0]?.[1] as string) ?? null) : null;

    return {
      total,
      byType,
      oldestEntry,
      newestEntry,
      databaseSize: undefined, // Redis doesn't expose this easily
    };
  }

  // ==================== Pruning ====================

  async prune(before: Date): Promise<number> {
    const client = this.getClient();
    const maxScore = before.getTime();

    const older = await client.zrangebyscore(this.key('entries', 'createdAt'), '-inf', maxScore);
    if (older.length === 0) return 0;

    const kept = await this.monitoredEntryIds();
    const ids = older.filter((id) => !kept.has(id));
    if (ids.length === 0) return 0;

    await this.deleteEntries(ids);

    this.logger.log(`Pruned ${ids.length} entries older than ${before.toISOString()}`);
    return ids.length;
  }

  /**
   * The entries a monitored tag is keeping.
   *
   * Monitoring a tag is how a reader says *do not let these go*, which is what
   * it means in Telescope and what nothing here did with it: the tag was
   * stored, listed and counted, and pruning deleted its entries with the rest.
   *
   * Age is what it protects against. The store's `maxEntries` ceiling still
   * applies — that is what bounds how much of the instance NestLens takes, and
   * a monitored tag on a busy route would otherwise have no bound at all.
   */
  private async monitoredEntryIds(): Promise<Set<string>> {
    const client = this.getClient();
    const monitored = await client.hkeys(this.key('monitored'));
    const kept = new Set<string>();

    if (monitored.length === 0) return kept;

    const reader = client.pipeline();
    for (const tag of monitored) {
      reader.smembers(this.key('tags', 'index', normalizeTag(tag)));
    }

    for (const [error, ids] of (await reader.exec()) ?? []) {
      if (error || !Array.isArray(ids)) continue;

      for (const id of ids as string[]) kept.add(id);
    }

    return kept;
  }

  async pruneByType(type: EntryType, before: Date): Promise<number> {
    const client = this.getClient();
    const maxScore = before.getTime();

    const olderThanCutoff = await client.zrangebyscore(
      this.key('entries', 'createdAt'),
      '-inf',
      maxScore,
    );

    // The type index is scored by id now, so it can no longer answer a time
    // question on its own; membership is what it is asked for instead.
    const typeKey = this.key('entries', 'type', type);
    const membership: (string | null)[] = [];

    for (const chunk of inChunks(olderThanCutoff)) {
      const reader = client.pipeline();
      for (const id of chunk) {
        reader.zscore(typeKey, id);
      }
      for (const [error, score] of (await reader.exec()) ?? []) {
        membership.push(error ? null : ((score as string | null) ?? null));
      }
    }

    const kept = await this.monitoredEntryIds();
    const ids = olderThanCutoff.filter((id, index) => membership[index] !== null && !kept.has(id));

    if (ids.length === 0) return 0;

    await this.deleteEntries(ids);

    return ids.length;
  }

  // ==================== Tag Methods ====================

  async addTags(entryId: number, tags: string[]): Promise<void> {
    const client = defineTagReference(this.getClient());

    // An entry that is not there cannot be tagged — the same rule the other
    // two backends follow. The collector tags an entry just after saving it,
    // and pruning or the entry cap can remove it in between; storing the tag
    // anyway left it counted for an id nothing else knows about.
    if (!(await client.exists(this.key('entries', String(entryId))))) {
      return;
    }

    const pipeline = client.pipeline();
    const reference = new Set<string>();

    for (const rawTag of tags) {
      // Normalize tags to uppercase for consistent storage
      const tag = rawTag.toUpperCase();
      pipeline.sadd(this.key('tags', String(entryId)), tag);
      pipeline.sadd(this.key('tags', 'index', tag), String(entryId));
      // The tag's name, so `getAllTags` knows which sets to measure. How many
      // entries carry it is not recorded here — see `getAllTags`.
      pipeline.sadd(this.key('tags', 'names'), tag);
      reference.add(tag);
    }

    // Copied into `entries:refs`, which outlives the entry's tag set: that is
    // read when the entry is shown and seldom after, so under `allkeys-lru`
    // it goes with the hash — and with it the only record of which tag
    // indexes still hold the id.
    if (reference.size > 0) {
      addTagReference(pipeline, this.refsKey(), `${entryId}:t`, [...reference]);
    }

    await pipeline.exec();
  }

  /** The hash naming what each entry is filed under. */
  private refsKey(): string {
    return this.key('entries', 'refs');
  }

  async removeTags(entryId: number, tags: string[]): Promise<void> {
    if (tags.length === 0) return;

    const pipeline = this.getClient().pipeline();

    for (const rawTag of tags) {
      // Normalize to uppercase for consistent lookup
      const tag = rawTag.toUpperCase();
      pipeline.srem(this.key('tags', String(entryId)), tag);
      pipeline.srem(this.key('tags', 'index', tag), String(entryId));
    }

    // The reference keeps a removed tag: it only has to name every index that
    // may hold the id, and removing an id that is not there does nothing.
    // Rewriting it here was a read and a write another `addTags` could fall
    // between.
    await pipeline.exec();
  }

  async getEntryTags(entryId: number): Promise<string[]> {
    const client = this.getClient();
    const tags = await client.smembers(this.key('tags', String(entryId)));
    return tags.sort();
  }

  /**
   * Every tag in use, and how many entries carry it.
   *
   * Counted from the sets that hold the answer rather than from a running
   * total kept alongside them. The total was maintained by three call sites,
   * none of which could see whether the set had actually changed: tagging an
   * entry twice counted it twice, removing a tag left the count behind, and
   * removing one that was never there drove it negative — `NEVER: -1`, hidden
   * from this list only by the filter below. A second source of truth for
   * something already recorded exactly once can only ever drift from it.
   *
   * One round trip: the names in one read, the sizes in one pipeline.
   */
  async getAllTags(): Promise<TagWithCount[]> {
    const client = this.getClient();
    const names = await client.smembers(this.key('tags', 'names'));

    if (names.length === 0) {
      return [];
    }

    const pipeline = client.pipeline();
    for (const tag of names) {
      pipeline.scard(this.key('tags', 'index', tag));
    }

    const results = (await pipeline.exec()) ?? [];

    return (
      names
        .map((tag, index) => {
          const [error, size] = results[index] ?? [null, 0];
          return { tag, count: error ? 0 : Number(size ?? 0) };
        })
        // A tag whose last entry was pruned keeps its name here and no members;
        // it is not in use, so it is not listed.
        .filter((t) => t.count > 0)
        .sort((a, b) => b.count - a.count || a.tag.localeCompare(b.tag))
    );
  }

  async findByTags(tags: string[], logic: 'AND' | 'OR' = 'OR', limit = 50): Promise<Entry[]> {
    if (tags.length === 0) return [];

    const client = this.getClient();
    // Normalize input tags to uppercase for case-insensitive matching
    const normalizedTags = tags.map((t) => t.toUpperCase());
    const tagKeys = normalizedTags.map((t) => this.key('tags', 'index', t));

    let ids: string[];
    if (logic === 'AND') {
      ids = await client.sinter(...tagKeys);
    } else {
      ids = await client.sunion(...tagKeys);
    }

    if (ids.length === 0) return [];

    const entries = await this.fetchEntriesByIds(ids.slice(0, limit));
    const sorted = entries.sort((a, b) => b.id - a.id);
    return this.hydrateEntriesWithTags(sorted);
  }

  // ==================== Monitored Tags ====================

  async addMonitoredTag(rawTag: string): Promise<MonitoredTag> {
    const tag = normalizeTag(rawTag);
    const client = this.getClient();
    const existing = await client.hget(this.key('monitored'), tag);

    if (existing) {
      return JSON.parse(existing);
    }

    const id = await client.incr(this.key('monitored', 'sequence'));
    const monitored: MonitoredTag = {
      id,
      tag,
      createdAt: new Date().toISOString(),
    };

    await client.hset(this.key('monitored'), tag, JSON.stringify(monitored));
    return monitored;
  }

  async removeMonitoredTag(rawTag: string): Promise<void> {
    const client = this.getClient();
    await client.hdel(this.key('monitored'), normalizeTag(rawTag));
  }

  async getMonitoredTags(): Promise<MonitoredTag[]> {
    const client = this.getClient();
    const all = await client.hgetall(this.key('monitored'));

    return Object.values(all)
      .filter((v) => v && v !== '')
      .map((v) => JSON.parse(v) as MonitoredTag)
      .sort((a, b) => a.tag.localeCompare(b.tag));
  }

  // ==================== Resolution ====================

  async resolveEntry(id: number): Promise<void> {
    const client = this.getClient();
    await client.hset(this.key('entries', String(id)), 'resolvedAt', new Date().toISOString());
  }

  async unresolveEntry(id: number): Promise<void> {
    const client = this.getClient();
    await client.hset(this.key('entries', String(id)), 'resolvedAt', '');
  }

  // ==================== Family Hash ====================

  async updateFamilyHash(id: number, familyHash: string): Promise<void> {
    const client = this.getClient();
    await client.hset(this.key('entries', String(id)), 'familyHash', familyHash);
    await client.sadd(this.key('family', familyHash), String(id));
    await client.hset(this.refsKey(), `${id}:f`, familyHash);
  }

  async findByFamilyHash(familyHash: string, limit = 50): Promise<Entry[]> {
    const client = this.getClient();
    const ids = await client.smembers(this.key('family', familyHash));

    if (ids.length === 0) return [];

    const entries = await this.fetchEntriesByIds(ids);
    const sorted = entries.sort((a, b) => b.id - a.id).slice(0, limit);
    return this.hydrateEntriesWithTags(sorted);
  }

  async getGroupedByFamilyHash(
    type?: EntryType,
    limit = 50,
  ): Promise<{ familyHash: string; count: number; latestEntry: Entry }[]> {
    const client = this.getClient();

    // Get all family hash keys
    const familyKeys = await client.keys(this.key('family', '*'));
    const groups: { familyHash: string; count: number; latestEntry: StoredEntry }[] = [];

    for (const key of familyKeys) {
      const familyHash = key.replace(this.key('family', ''), '');
      const ids = await client.smembers(key);

      if (ids.length === 0) continue;

      // Get entries for this family
      const entries = await this.fetchEntriesByIds(ids);
      const filtered = type ? entries.filter((e) => e.type === type) : entries;

      if (filtered.length === 0) continue;

      // Sort and get latest
      filtered.sort((a, b) => b.id - a.id);
      const [latestEntry] = await this.hydrateEntriesWithTags([filtered[0]]);

      groups.push({
        familyHash,
        count: filtered.length,
        latestEntry,
      });
    }

    return groups
      .sort((a, b) => b.count - a.count || b.latestEntry.id - a.latestEntry.id)
      .slice(0, limit);
  }

  // ==================== Lifecycle ====================

  onModuleDestroy(): void {
    this.close().catch((err) => {
      this.logger.error('Error closing Redis connection', err);
    });
  }

  // ==================== Private Helpers ====================

  private async fetchEntriesByIds(ids: string[]): Promise<StoredEntry[]> {
    if (ids.length === 0) return [];

    const client = this.getClient();
    const pipeline = client.pipeline();

    for (const id of ids) {
      pipeline.hgetall(this.key('entries', id));
    }

    const results = await pipeline.exec();
    const entries: StoredEntry[] = [];

    for (const [err, data] of results ?? []) {
      if (err || !data || typeof data !== 'object') continue;
      const hash = data as Record<string, string>;
      if (!hash.id) continue;

      const entry = this.hashToEntry(hash);
      if (entry) entries.push(entry);
    }

    return entries;
  }

  private hashToEntry(hash: Record<string, string>): StoredEntry | null {
    try {
      return {
        id: parseInt(hash.id, 10),
        type: hash.type as EntryType,
        requestId: hash.requestId || undefined,
        payload: JSON.parse(hash.payload || '{}'),
        createdAt: hash.createdAt,
        familyHash: hash.familyHash || undefined,
        resolvedAt: hash.resolvedAt || undefined,
      } as StoredEntry;
    } catch {
      return null;
    }
  }

  /**
   * Attaches each entry's tags.
   *
   * One round trip for the page. It used to be one per row, which a list of
   * fifty paid fifty times over on every poll — 146 ms of a 257 ms dashboard
   * refresh against a Redis one millisecond away, nearly all of it waiting.
   */
  private async hydrateEntriesWithTags(entries: StoredEntry[]): Promise<StoredEntry[]> {
    if (entries.length === 0) return [];

    const client = this.getClient();
    const reader = client.pipeline();

    for (const entry of entries) {
      reader.smembers(this.key('tags', String(entry.id)));
    }

    const results = (await reader.exec()) ?? [];

    return entries.map((entry, index) => {
      const [error, tags] = results[index] ?? [];
      return {
        ...entry,
        tags: error || !Array.isArray(tags) ? [] : (tags as string[]).slice().sort(),
      };
    });
  }

  /**
   * Removes entries and every index that mentions them.
   *
   * In pipelines, because this is what pruning does and pruning is the only
   * thing keeping the store bounded. One entry at a time cost eight sequential
   * round trips — 22 ms an entry against a Redis one millisecond away, so an
   * hourly prune of ten thousand entries took nearly four minutes of solid
   * traffic. Past a few hundred entries an hour it could not keep up at all,
   * and a store nothing removes from grows until Redis runs out of memory.
   */
  private async deleteEntries(ids: string[]): Promise<void> {
    if (ids.length === 0) return;

    const client = this.getClient();

    for (const chunk of inChunks(ids)) {
      // What each entry belongs to has to be read before it can be unlinked.
      const reader = client.pipeline();
      for (const id of chunk) {
        reader.hgetall(this.key('entries', id));
        reader.smembers(this.key('tags', id));
        reader.hmget(this.refsKey(), `${id}:r`, `${id}:f`, `${id}:t`);
      }
      const read = (await reader.exec()) ?? [];

      const writer = client.pipeline();

      chunk.forEach((id, index) => {
        const [hashError, hashValue] = read[index * 3] ?? [];
        const [tagError, tagValue] = read[index * 3 + 1] ?? [];
        const [refsError, refsValue] = read[index * 3 + 2] ?? [];
        const [requestRef, familyRef, tagsRef] = refsError
          ? []
          : ((refsValue as (string | null)[] | undefined) ?? []);

        const hash = hashError ? undefined : (hashValue as Record<string, string> | undefined);
        // A hash that is gone was evicted — `allkeys-lru` takes the least
        // recently read keys, and an entry's hash is read once — or removed
        // by another worker. Its id is taken out of the indexes all the same:
        // skipped, it stayed in every sorted set for good, each one counted
        // as an entry and chosen again by the ceiling as the oldest, so the
        // count grew past `maxEntries` with every eviction. Which type index
        // held it is not known any more, so it goes from every one; its
        // request, family and tags are read from `entries:refs`, which is
        // written on every save and so is never the least recently used.
        const types = hash?.type ? [hash.type] : ENTRY_TYPES;
        const requestId = hash?.requestId || requestRef;
        const familyHash = hash?.familyHash || familyRef;

        writer.del(this.key('entries', id));
        writer.zrem(this.key('entries', 'all'), id);
        for (const type of types) writer.zrem(this.key('entries', 'type', type), id);
        writer.zrem(this.key('entries', 'createdAt'), id);
        writer.zrem(this.key('entries', 'type', 'request', 'rest'), id);

        if (requestId) {
          writer.srem(this.key('entries', 'request', requestId), id);
        }

        if (familyHash) {
          writer.srem(this.key('family', familyHash), id);
        }

        // Redis removes a set when its last member goes, so nothing is left
        // behind empty.
        const tags = new Set(tagError ? [] : ((tagValue as string[]) ?? []));
        for (const tag of tagsInReference(tagsRef)) tags.add(tag);
        for (const tag of tags) {
          writer.srem(this.key('tags', 'index', tag), id);
        }
        writer.del(this.key('tags', id));
        writer.hdel(this.refsKey(), `${id}:r`, `${id}:f`, `${id}:t`);
      });

      await writer.exec();
    }
  }
}
