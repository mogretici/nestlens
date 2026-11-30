/**
 * A request is found by the host it was sent to, with or without its headers.
 *
 * The hostname filter read a request's host from `headers.host`, so with
 * `watchers.request.captureHeaders: false` no request matched any hostname.
 * The watcher records the Host as `payload.hostname` whatever that option
 * says, and an entry recorded before that still matches by its header.
 */
import { describe, it, expect, beforeAll, afterAll, vi } from 'vitest';
import { mkdtempSync, rmSync } from 'fs';
import { tmpdir } from 'os';
import { join } from 'path';
import { MemoryStorage } from '../../../core/storage/memory.storage';
import { RedisStorage } from '../../../core/storage/redis.storage';
import { SqliteStorage } from '../../../core/storage/sqlite.storage';
import { StorageInterface } from '../../../core/storage/storage.interface';
import { RequestEntry } from '../../../types';

const REDIS_URL = process.env.REDIS_URL;

const request = (path: string, fields: Partial<RequestEntry['payload']>): RequestEntry => ({
  type: 'request',
  createdAt: new Date().toISOString(),
  payload: {
    method: 'GET',
    url: path,
    path,
    query: {},
    params: {},
    statusCode: 200,
    duration: 1,
    ...fields,
  },
});

const hostnamesOf = async (storage: StorageInterface, hostname: string): Promise<string[]> => {
  const { data } = await storage.findWithCursor('request', {
    limit: 50,
    filters: { hostnames: [hostname] },
  });
  return data.map((entry) => (entry as RequestEntry).payload.path).sort();
};

const behaves = (name: string, open: () => Promise<StorageInterface>): void => {
  describe(name, () => {
    vi.setConfig({ testTimeout: 60_000, hookTimeout: 60_000 });
    let storage: StorageInterface;

    beforeAll(async () => {
      storage = await open();
      await storage.clear();
      await storage.save(request('/recorded-without-headers', { hostname: 'shop.example:8080' }));
      await storage.save(request('/recorded-before', { headers: { host: 'shop.example' } }));
      await storage.save(request('/elsewhere', { hostname: 'admin.example' }));
    });

    afterAll(async () => {
      await storage.clear();
      await storage.close();
    });

    it('finds a request by its recorded hostname, and one recorded with only its header', async () => {
      expect(await hostnamesOf(storage, 'shop.example')).toEqual([
        '/recorded-before',
        '/recorded-without-headers',
      ]);
    });

    it('finds nothing else', async () => {
      expect(await hostnamesOf(storage, 'admin')).toEqual(['/elsewhere']);
    });
  });
};

const workspace = mkdtempSync(join(tmpdir(), 'nestlens-hostname-'));
afterAll(() => rmSync(workspace, { recursive: true, force: true }));

behaves('memory', async () => {
  const storage = new MemoryStorage();
  await storage.initialize();
  return storage;
});

behaves('sqlite', async () => {
  const storage = new SqliteStorage(join(workspace, 'hostname.db'), 10_000);
  await storage.initialize();
  return storage;
});

describe.skipIf(!REDIS_URL)('with REDIS_URL', () => {
  behaves('redis', async () => {
    const url = new URL(REDIS_URL!);
    const storage = new RedisStorage({
      host: url.hostname,
      port: Number(url.port || 6379),
      db: 13,
      keyPrefix: 'nestlens-hostname-test:',
    });
    await storage.initialize();
    return storage;
  });
});
