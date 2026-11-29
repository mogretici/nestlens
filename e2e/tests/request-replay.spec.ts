import { test, expect } from '@playwright/test';

/**
 * Replaying a request from its page, against the example application.
 *
 * The recorded `Authorization` is stored masked, so the editor names it and
 * will not send until it is dealt with; sending takes a second press; the
 * answer comes back from the application, and the replay is recorded as a
 * request of its own, tagged REPLAY and linked to the one it was sent from.
 */
const APPLICATION = 'http://localhost:3000';
const API = `${APPLICATION}/nestlens/__nestlens__/api`;

interface RequestEntry {
  id: number;
  requestId: string;
  payload: { path: string; url: string; replayOf?: number };
}

test('a recorded request is edited, confirmed and sent again', async ({ page, request }) => {
  const original = await request.get(`${APPLICATION}/products/1?from=replay-e2e`, {
    headers: { Authorization: 'Bearer e2e-secret' },
  });
  expect(original.ok()).toBe(true);
  const requestId = original.headers()['x-nestlens-request-id'];

  let recorded: RequestEntry | undefined;
  await expect(async () => {
    const response = await request.get(`${API}/requests`, { params: { requestId, limit: 1 } });
    recorded = ((await response.json()) as { data: RequestEntry[] }).data[0];
    expect(recorded?.payload.url).toBe('/products/1?from=replay-e2e');
  }).toPass({ timeout: 15_000 });

  await page.goto(`/requests/${recorded!.id}`);
  const card = page.getByRole('region', { name: 'Replay', exact: true });
  await card.getByRole('button', { name: 'Replay' }).click();

  await expect(card.getByLabel('Path')).toHaveValue('/products/1?from=replay-e2e');
  const unresolved = card.getByRole('alert');
  await expect(unresolved.getByText('header authorization')).toBeVisible();
  await expect(card.getByRole('button', { name: 'Send', exact: true })).toBeDisabled();

  await unresolved.getByRole('button', { name: 'Remove masked headers' }).click();
  await card.getByLabel('Path').fill('/products/1?from=replay-e2e-again');
  await card.getByRole('button', { name: 'Send', exact: true }).click();
  await expect(card.getByText(/runs the application's code again/)).toBeVisible();
  await card.getByRole('button', { name: 'Send it' }).click();

  const result = card.getByRole('region', { name: 'Replay result' });
  await expect(result.getByText('200', { exact: true })).toBeVisible();
  await expect(result.getByText('host', { exact: true })).toBeVisible();

  await expect(async () => {
    const response = await request.get(`${API}/entries/cursor`, {
      params: { type: 'request', tags: 'REPLAY', limit: 20 },
    });
    const replays = (await response.json()) as { data: RequestEntry[] };
    const replayed = replays.data.find(
      (entry) => entry.payload.url === '/products/1?from=replay-e2e-again',
    );
    expect(replayed?.payload.replayOf).toBe(recorded!.id);
  }).toPass({ timeout: 15_000 });
});
