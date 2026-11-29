/**
 * The suites touch Redis databases 12 and 13 and nothing else.
 *
 * A run against a developer's Redis wrote into databases 0, 3, 4, 6, 9, 10,
 * 11, 14 and 15 — each suite had picked a number of its own — while the Redis
 * they point at is the one holding the developer's data. Two guards:
 *
 * - the client refuses to connect to any other database on the server under
 *   test (`support/redis-database-guard.ts`, installed for every spec), which
 *   catches a client given no database at all;
 * - this scan fails on a spec that reaches a real server (`REDIS_URL`) and
 *   writes another database number, so the mistake is named in review rather
 *   than at run time on a machine with Redis.
 */
import { describe, it, expect, beforeEach, afterEach } from 'vitest';
import { readdirSync, readFileSync, statSync } from 'fs';
import { join, relative } from 'path';
import Redis from 'ioredis';
import { TEST_REDIS_DATABASES, isAllowedTestConnection } from './support/redis-database-guard';

const ROOT = join(__dirname, '..', '..');
const ROOTS = ['src/__tests__', 'e2e', 'example/test', 'example/src'];

const DATABASE_PATTERNS: RegExp[] = [
  /\bdb:\s*(\d+)/g,
  /\bDB\s*=\s*(\d+)/g,
  /withDatabase\([^,()]+,\s*(\d+)\s*\)/g,
  /pathname\s*=\s*['"`]\/(\d+)/g,
  /rediss?:\/\/[^'"`\s]*?:\d+\/(\d+)/g,
  /\.select\(\s*(\d+)/g,
];

const withoutComments = (source: string): string =>
  source
    .replace(/\/\*[\s\S]*?\*\//g, (comment) => comment.replace(/[^\n]/g, ' '))
    .replace(/(^|[^:])\/\/.*$/gm, '$1');

/** Every database number a source names, with its line. */
const databasesNamed = (source: string): { db: number; line: number }[] => {
  const code = withoutComments(source);
  const found: { db: number; line: number }[] = [];

  for (const pattern of DATABASE_PATTERNS) {
    for (const match of code.matchAll(pattern)) {
      found.push({
        db: Number(match[1]),
        line: code.slice(0, match.index).split('\n').length,
      });
    }
  }

  return found;
};

const sourcesUnder = (directory: string): string[] => {
  const absolute = join(ROOT, directory);
  let names: string[];
  try {
    names = readdirSync(absolute);
  } catch {
    return [];
  }

  return names.flatMap((name) => {
    if (name === 'node_modules' || name === 'fixtures') return [];
    const path = join(absolute, name);
    if (statSync(path).isDirectory()) return sourcesUnder(join(directory, name));

    return /\.(ts|mts|js|mjs)$/.test(name) ? [path] : [];
  });
};

const specsReachingRedis = ROOTS.flatMap(sourcesUnder).filter(
  (path) => path !== __filename && readFileSync(path, 'utf8').includes('REDIS_URL'),
);

describe('the Redis databases the suites use', () => {
  it('finds the suites that reach a real Redis', () => {
    expect(specsReachingRedis.length).toBeGreaterThan(15);
  });

  it('names no database but 12 and 13 in any of them', () => {
    const offending = specsReachingRedis.flatMap((path) =>
      databasesNamed(readFileSync(path, 'utf8'))
        .filter(({ db }) => !TEST_REDIS_DATABASES.includes(db))
        .map(({ db, line }) => `${relative(ROOT, path)}:${line} names database ${db}`),
    );

    expect(offending).toEqual([]);
  });

  it('catches each way a spec names a database', () => {
    const fixture = [
      "new RedisStorage({ host, port, db: 4, keyPrefix: 'x:' });",
      'const DB = 0;',
      'withDatabase(REDIS_URL, 9);',
      "url.pathname = '/3';",
      "new Redis('redis://127.0.0.1:6379/1');",
      'await client.select(15);',
      '// db: 7 in a comment is not a connection',
    ].join('\n');

    expect(databasesNamed(fixture).map(({ db }) => db)).toEqual([4, 0, 9, 3, 1, 15]);
  });

  describe('on the server under test', () => {
    // A server under test where nothing listens: if the guard let a client
    // through, it would fail on a refused connection, never reaching a Redis
    // that holds data.
    const UNDER_TEST = 'redis://127.0.0.1:1';
    let previous: string | undefined;

    beforeEach(() => {
      previous = process.env.REDIS_URL;
      process.env.REDIS_URL = UNDER_TEST;
    });

    afterEach(() => {
      if (previous === undefined) delete process.env.REDIS_URL;
      else process.env.REDIS_URL = previous;
    });

    const lazy = { host: '127.0.0.1', port: 1, lazyConnect: true, maxRetriesPerRequest: 0 };

    it('refuses a client for another database, or for none', () => {
      expect(() => new Redis({ ...lazy, db: 4 }).connect()).toThrow(/database 4 at 127\.0\.0\.1:1/);
      expect(() => new Redis(`${UNDER_TEST}/3`, { lazyConnect: true }).connect()).toThrow(
        /database 3/,
      );
      expect(() => new Redis({ ...lazy }).connect()).toThrow(/database 0/);
    });

    it('refuses switching to another database', async () => {
      const client = new Redis({ ...lazy, db: 12 });

      await expect(client.select(4)).rejects.toThrow(/database 4/);
      client.disconnect();
    });
  });

  it('allows 12 and 13, and leaves other servers alone', () => {
    expect(isAllowedTestConnection('127.0.0.1', 6379, 12)).toBe(true);
    expect(isAllowedTestConnection('localhost', 6379, 13)).toBe(true);
    expect(isAllowedTestConnection('127.0.0.1', 6379, 0)).toBe(false);
    expect(isAllowedTestConnection('127.0.0.1', 1, 0)).toBe(true);
  });
});
