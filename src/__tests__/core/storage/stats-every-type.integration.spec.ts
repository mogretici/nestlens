/**
 * `byType` names every entry type, on every backend, with 0 where there are none.
 *
 * Measured on a deployment's staging server: `/api/stats` answered with no
 * `request` key at all. Each backend counted only the types it held, so a
 * type with nothing stored — every request pruned, a `failures-only` preset
 * that keeps no ordinary request, a fresh store — went missing rather than
 * reading 0, while `EntryStats.byType` is typed as having every key. A reader
 * of `byType.request` got `undefined`, and a dashboard or an agent comparing
 * counts could not tell "none" from "not counted".
 */
import { describe, it, expect, beforeAll, afterAll, vi } from 'vitest';
import { mkdtempSync, rmSync } from 'fs';
import { tmpdir } from 'os';
import { join } from 'path';
import { MemoryStorage } from '../../../core/storage/memory.storage';
import { RedisStorage } from '../../../core/storage/redis.storage';
import { SqliteStorage } from '../../../core/storage/sqlite.storage';
import { StorageInterface } from '../../../core/storage/storage.interface';
import { ENTRY_TYPES, Entry } from '../../../types';

const REDIS_URL = process.env.REDIS_URL;

describe('stats name every entry type', () => {
  vi.setConfig({ testTimeout: 30_000, hookTimeout: 30_000 });

  let workspace: string;
  const backends: { name: string; storage: StorageInterface }[] = [];

  beforeAll(async () => {
    workspace = mkdtempSync(join(tmpdir(), 'nestlens-stats-'));
    backends.push(
      { name: 'memory', storage: new MemoryStorage() },
      { name: 'sqlite', storage: new SqliteStorage(join(workspace, 'stats.db')) },
    );
    if (REDIS_URL) {
      const url = new URL(REDIS_URL);
      backends.push({
        name: 'redis',
        storage: new RedisStorage({
          host: url.hostname,
          port: Number(url.port || 6379),
          db: 12,
          keyPrefix: 'nestlens-zero-stats-test:',
        }),
      });
    }
    for (const { storage } of backends) {
      await storage.initialize();
      await storage.clear();
    }
  });

  afterAll(async () => {
    for (const { storage } of backends) {
      await storage.clear();
      await storage.close();
    }
    rmSync(workspace, { recursive: true, force: true });
  });

  const zeroes = Object.fromEntries(ENTRY_TYPES.map((type) => [type, 0]));

  it.each(['memory', 'sqlite', 'redis'])('%s: an empty store counts 0 of each', async (name) => {
    const backend = backends.find((candidate) => candidate.name === name);
    if (!backend) return;

    expect((await backend.storage.getStats()).byType).toEqual(zeroes);
    expect((await backend.storage.getStorageStats()).byType).toEqual(zeroes);
  });

  it.each(['memory', 'sqlite', 'redis'])(
    '%s: a store with no request still names request, as 0',
    async (name) => {
      const backend = backends.find((candidate) => candidate.name === name);
      if (!backend) return;

      await backend.storage.save({
        type: 'log',
        payload: { level: 'error', message: 'kept by failures-only' },
        createdAt: new Date().toISOString(),
      } as Entry);

      const stats = await backend.storage.getStats();
      expect(stats.byType).toEqual({ ...zeroes, log: 1 });
      expect(stats.byType.request).toBe(0);
      expect((await backend.storage.getStorageStats()).byType.request).toBe(0);
    },
  );
});
