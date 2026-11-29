/**
 * The line NestLens prints when it starts.
 *
 * It used to say `NestLens initialized`, which is true and says nothing. An
 * application reported four configuration mistakes found by reading Redis and
 * this library's source — entries in database 0 while `db: 1` was configured,
 * a store recording health checks and nothing else, a webhook that could not
 * fire — and three of the four are visible here the moment the process starts.
 */
import { describe, it, expect, vi } from 'vitest';
import { startupSummary, waitingWatchersWarning } from '../startup-summary';
import { WatcherStatusReport } from '../watchers/watcher-status.service';
import { NestLensConfig } from '../nestlens.config';

describe('the startup summary', () => {
  it('says it is recording everything by default', () => {
    expect(startupSummary({})).toContain('recording everything');
  });

  it('says request replay is on, which runs application code from the dashboard', () => {
    expect(startupSummary({ replay: { enabled: true } })).toContain('request replay on');
  });

  it('says query plans are on where they are allowed, and nothing where they are not', () => {
    vi.stubEnv('NODE_ENV', 'development');
    expect(startupSummary({})).toContain('query plans on');
    expect(startupSummary({ watchers: { query: { explain: false } } })).not.toContain(
      'query plans',
    );
    expect(startupSummary({ watchers: { query: false } })).not.toContain('query plans');

    vi.stubEnv('NODE_ENV', 'production');
    expect(startupSummary({})).not.toContain('query plans');
    expect(
      startupSummary({ watchers: { query: { explain: { allowedEnvironments: ['production'] } } } }),
    ).toContain('query plans on');
    vi.unstubAllEnvs();
  });

  it('says nothing about replay where it is not allowed, as replay does not run there', () => {
    vi.stubEnv('NODE_ENV', 'production');
    expect(startupSummary({ replay: { enabled: true } })).not.toContain('replay');
    expect(
      startupSummary({ replay: { enabled: true, allowedEnvironments: ['production'] } }),
    ).toContain('request replay on');
    vi.unstubAllEnvs();
  });

  it('says nothing about replay while it is off', () => {
    expect(startupSummary({})).not.toContain('replay');
    expect(startupSummary({ replay: { enabled: false } })).not.toContain('replay');
  });

  it('says what a rate of zero really keeps', () => {
    const line = startupSummary({ sampling: { rate: 0, always: ['exception', 'graphql'] } });

    expect(line).toContain('only what `always` names (exception+graphql)');
  });

  it('says the percentage when there is one', () => {
    expect(startupSummary({ sampling: { rate: 0.1 } })).toContain('sampling 10% of requests');
  });

  it('names the Redis database, which is where an entry goes missing', () => {
    const line = startupSummary({
      storage: { driver: 'redis', redis: { url: 'redis://host:6379', db: 1 } },
    });

    expect(line).toContain('redis storage on db 1');
  });

  it('reads the database out of the URL when that is where it is', () => {
    const line = startupSummary({
      storage: { driver: 'redis', redis: { url: 'redis://host:6379/4' } },
    });

    expect(line).toContain('redis storage on db 4');
  });

  it('names the SQLite file', () => {
    const line = startupSummary({
      storage: { driver: 'sqlite', sqlite: { filename: '/data/nestlens.db' } },
    });

    expect(line).toContain('/data/nestlens.db');
  });

  it('says both bounds on what is kept', () => {
    const line = startupSummary({
      pruning: { maxAge: 336 },
      storage: { maxEntries: 50_000 },
    });

    // The two units side by side, which is where a reader loses them.
    expect(line).toContain('keeping 336h or 50,000 entries, pruning every 60m');
  });

  it('says when pruning is off', () => {
    expect(startupSummary({ pruning: { enabled: false } })).toContain('pruning off');
  });

  it('counts the webhooks', () => {
    const line = startupSummary({
      alerting: { enabled: true, webhooks: [{ url: 'http://a' }, { url: 'http://b' }] },
    });

    expect(line).toContain('2 alerting webhooks');
  });

  it('says nothing about alerting when there is none', () => {
    expect(startupSummary({})).not.toContain('webhook');
  });

  it('says where the dashboard is when it has a listener of its own', () => {
    const line = startupSummary({ server: { host: '0.0.0.0', port: 3001 }, path: '/nestlens' });

    expect(line).toContain('dashboard on 0.0.0.0:3001/nestlens, not mounted on the application');
  });

  it('says where it is mounted otherwise', () => {
    expect(startupSummary({ path: '/admin/monitoring' })).toContain(
      'dashboard mounted at /admin/monitoring',
    );
  });

  it('reads as one line', () => {
    const line = startupSummary({
      preset: 'failures-only',
      sampling: { rate: 0, always: ['exception', 'graphql'] },
      storage: { driver: 'redis', redis: { url: 'redis://host:6379', db: 1 } },
      pruning: { maxAge: 336 },
      alerting: { enabled: true, webhooks: [{ url: 'http://a' }] },
      server: { host: '0.0.0.0', port: 3001 },
    } as NestLensConfig);

    expect(line.split('\n')).toHaveLength(1);
    expect(line).toContain('·');
  });
});

describe('the warning for watchers recording nothing', () => {
  const redis: WatcherStatusReport = {
    type: 'redis',
    option: 'watchers.redis',
    state: 'waiting',
    reason: 'No Redis client is provided under NESTLENS_REDIS_CLIENT.',
    docs: 'https://nestlens-docs.vercel.app/docs/watchers/redis#provide-redis-client-to-nestlens',
  };

  it('puts each watcher on a line of its own, with its reason and its fix', () => {
    const lines = waitingWatchersWarning([redis], {}).split('\n');

    expect(lines[0]).toBe('1 enabled watcher is recording nothing, so its tab stays empty:');
    expect(lines[1]).toBe(`  watchers.redis: ${redis.reason} Fix: ${redis.docs}`);
  });

  it('counts in the plural', () => {
    const line = waitingWatchersWarning([redis, { ...redis, option: 'watchers.log' }], {});

    expect(line).toMatch(/^2 enabled watchers are recording nothing, so their tabs stay empty:/);
  });

  it('names the route under the configured mount point, the root included', () => {
    expect(waitingWatchersWarning([redis], { path: '/debug' })).toContain(
      'GET /debug/__nestlens__/api/watchers',
    );
    expect(waitingWatchersWarning([redis], { path: '/' })).toContain(
      'GET /__nestlens__/api/watchers',
    );
  });
});
