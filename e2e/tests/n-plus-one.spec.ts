import { test, expect } from '@playwright/test';

/**
 * An N+1 in the example application, from the request to its runs.
 *
 * `GET /orders/lines` reads a product per order line, one SELECT each. The
 * query watcher names that statement on the request's entry and tags each run
 * `N+1`; the request's page says so at the top and links to the runs, which
 * the queries list then shows for that request alone.
 */
const APPLICATION = 'http://localhost:3000';
const API = `${APPLICATION}/nestlens/__nestlens__/api`;

interface RequestEntry {
  id: number;
  requestId: string;
  payload: { path: string; nPlusOne?: { query: string; count: number }[] };
}

test('a request that ran a statement per row says so, and links to the runs', async ({
  page,
  request,
}) => {
  const lines = await request.get(`${APPLICATION}/orders/lines`);
  expect(lines.ok()).toBe(true);
  const lineCount = ((await lines.json()) as unknown[]).length;
  const requestId = lines.headers()['x-nestlens-request-id'];
  expect(requestId).toBeTruthy();

  // Recorded within a second, when the buffer is written.
  let recorded: RequestEntry | undefined;
  await expect(async () => {
    const response = await request.get(`${API}/requests`, {
      params: { nPlusOne: 'true', requestId, limit: 1 },
    });
    recorded = ((await response.json()) as { data: RequestEntry[] }).data[0];
    expect(recorded?.payload.nPlusOne?.[0]?.count).toBe(lineCount);
  }).toPass({ timeout: 15_000 });

  await page.goto(`/requests/${recorded!.id}`);
  const callout = page.getByRole('region', { name: /N\+1 Queries/i });
  await expect(callout).toBeVisible();
  await expect(callout.getByText(`${lineCount} times`)).toBeVisible();
  await expect(callout.getByText(/from "products"/)).toBeVisible();

  await callout.getByRole('link', { name: 'View the runs' }).click();
  await expect(page).toHaveURL(/\/queries\?/);
  const url = new URL(page.url());
  expect(url.searchParams.get('requestId')).toBe(requestId);
  expect(url.searchParams.get('tags')).toBe('N+1');
  await expect(page.locator('main tbody tr[aria-rowindex]')).toHaveCount(lineCount);
});
