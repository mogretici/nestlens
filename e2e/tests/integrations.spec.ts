import { test, expect, type APIRequestContext, type Locator, type Page } from '@playwright/test';

/**
 * The example application records through real integrations, and the
 * dashboard shows it.
 *
 * The example used to fabricate most of its entries by calling the collector
 * directly, so this suite never exercised a watcher's integration, and from
 * 0.20.0 the sidebar marked those tabs `waiting` while they showed data. Now
 * each watcher records through what its documentation tells a user to wire —
 * TypeORM, cache-manager, EventEmitter2, HttpService, @nestjs/schedule,
 * nodemailer, CQRS, BullMQ, ioredis — and this checks both halves: the API
 * says the watcher is recording, and its tab holds rows from
 * `test-requests.sh` (run by the global setup).
 *
 * Jobs and Redis need the example to have `REDIS_URL`. The E2E workflow sets
 * it; without it they must say `waiting`, which is the honest answer.
 */
const APPLICATION = 'http://localhost:3000';
const WATCHERS = `${APPLICATION}/nestlens/__nestlens__/api/watchers`;

const WITH_REDIS = Boolean(process.env.REDIS_URL);

/** Entry type, and the dashboard route of its tab. */
const IN_PROCESS: readonly (readonly [type: string, route: string])[] = [
  ['request', 'requests'],
  ['exception', 'exceptions'],
  ['log', 'logs'],
  ['query', 'queries'],
  ['model', 'models'],
  ['cache', 'cache'],
  ['event', 'events'],
  ['schedule', 'schedule'],
  ['mail', 'mail'],
  ['http-client', 'http-client'],
  ['notification', 'notifications'],
  ['gate', 'gates'],
  ['batch', 'batches'],
  ['dump', 'dumps'],
  ['command', 'commands'],
  ['view', 'views'],
  ['graphql', 'graphql'],
];

/**
 * Rows that are entries. The empty state is a row of the same table — one cell
 * across every column — so `tbody tr` alone finds a tab with nothing in it.
 */
const entryRows = (page: Page): Locator => page.locator('main tbody tr[aria-rowindex]');

interface WatcherStatus {
  type: string;
  state: string;
}

const states = async (request: APIRequestContext): Promise<Record<string, string>> => {
  const response = await request.get(WATCHERS);
  expect(response.ok()).toBe(true);
  const { data } = (await response.json()) as { data: WatcherStatus[] };
  return Object.fromEntries(data.map(({ type, state }) => [type, state]));
};

test.describe('Watchers recording through real integrations', () => {
  test('the API reports every in-process watcher as recording', async ({ request }) => {
    const reported = await states(request);

    for (const [type] of IN_PROCESS) {
      expect(reported[type], type).toBe('recording');
    }
  });

  test(`job and redis are ${WITH_REDIS ? 'recording' : 'waiting'}`, async ({ request }) => {
    const reported = await states(request);
    const expected = WITH_REDIS ? 'recording' : 'waiting';

    expect(reported.job, 'job').toBe(expected);
    expect(reported.redis, 'redis').toBe(expected);
  });

  for (const [type, route] of IN_PROCESS) {
    test(`the ${route} tab lists entries, and is not marked waiting`, async ({ page }) => {
      await page.goto(`/${route}`);

      await expect(entryRows(page).first()).toBeVisible();
      await expect(page.getByTestId(`waiting-${type}`)).toHaveCount(0);
    });
  }

  test.describe('with REDIS_URL', () => {
    test.skip(!WITH_REDIS, 'the example runs without REDIS_URL');

    test('the redis tab lists the commands of the view counter', async ({ page }) => {
      await page.goto('/redis');

      await expect(entryRows(page).first()).toBeVisible();
      await expect(page.getByTestId('waiting-redis')).toHaveCount(0);
    });

    // NestLens bug, found by this example: `setupBullMQQueue()` reads the
    // connection from `queue.client`, which BullMQ 6 no longer has, and never
    // passes the queue's prefix, so its QueueEvents listens somewhere else and
    // the tab stays empty while the watcher reports `recording`. When this
    // starts passing, drop `test.fail()`.
    test('the jobs tab lists the invoice jobs orders queue', async ({ page }) => {
      test.fail();
      await page.goto('/jobs');

      await expect(entryRows(page).first()).toBeVisible({ timeout: 5_000 });
    });
  });

  test.describe('without REDIS_URL', () => {
    test.skip(WITH_REDIS, 'the example runs with REDIS_URL');

    test('the sidebar marks jobs and redis as recording nothing', async ({ page }) => {
      await page.goto('/requests');

      await expect(page.getByTestId('waiting-job').first()).toBeAttached();
      await expect(page.getByTestId('waiting-redis').first()).toBeAttached();
    });
  });
});
