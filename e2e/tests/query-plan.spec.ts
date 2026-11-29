import { test, expect } from '@playwright/test';

/**
 * A recorded query's plan, asked for from its detail page.
 *
 * The example runs TypeORM on SQLite, so the plan is SQLite's tree.
 * `GET /products/1` reads the product with a lookup by primary key.
 */
const APPLICATION = 'http://localhost:3000';
const API = `${APPLICATION}/nestlens/__nestlens__/api`;

interface QueryEntry {
  id: number;
  payload: { query: string };
}

test('the Explain button shows the plan of a recorded SELECT', async ({ page, request }) => {
  expect((await request.get(`${APPLICATION}/products/1`)).ok()).toBe(true);

  let select: QueryEntry | undefined;
  await expect(async () => {
    const response = await request.get(`${API}/queries`, { params: { limit: 200 } });
    select = ((await response.json()) as { data: QueryEntry[] }).data.find(({ payload }) =>
      /^SELECT .* FROM "products"/.test(payload.query),
    );
    expect(select).toBeDefined();
  }).toPass({ timeout: 15_000 });

  await page.goto(`/queries/${select!.id}`);
  const panel = page.getByRole('region', { name: 'Query Plan' });
  await panel.getByRole('button', { name: 'Explain' }).click();

  await expect(panel.getByLabel('Query plan')).toContainText('QUERY PLAN');
  await expect(panel.getByText('sqlite')).toBeVisible();
});
