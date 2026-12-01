import { test, expect } from '@playwright/test';

/**
 * A GraphQL operation's response, which the watcher does not keep by default.
 *
 * `watchers.graphql.captureResponse` is off unless set, as it is in the example
 * application. The Response tab used to show `{}` — an empty object nobody
 * received — and a production user took it for a bug. The entry now names the
 * option that kept the response out, and the page says so.
 */
const APPLICATION = 'http://localhost:3000';
const API = `${APPLICATION}/nestlens/__nestlens__/api`;

interface GraphQLEntry {
  id: number;
  payload: {
    operationName?: string;
    responseData?: unknown;
    notCaptured?: { field: string; option: string }[];
  };
}

test('an operation whose response was not captured says which option to turn on', async ({
  page,
  request,
}) => {
  const operationName = `NotCaptured${Date.now()}`;
  const answer = await request.post(`${APPLICATION}/graphql`, {
    data: { query: `query ${operationName} { users { id } }`, operationName },
  });
  expect(answer.ok()).toBe(true);

  // Recorded within a second, when the buffer is written.
  let recorded: GraphQLEntry | undefined;
  await expect(async () => {
    const response = await request.get(`${API}/entries/cursor`, {
      params: { type: 'graphql', operationNames: operationName, limit: 1 },
    });
    recorded = ((await response.json()) as { data: GraphQLEntry[] }).data[0];
    expect(recorded?.payload.notCaptured).toContainEqual({
      field: 'responseData',
      option: 'watchers.graphql.captureResponse',
    });
  }).toPass({ timeout: 15_000 });
  expect(recorded!.payload.responseData).toBeUndefined();

  // Apollo answers /graphql outside Nest's controllers, so the request watcher
  // records no entry of the POST — the GraphQL page's claim for
  // `captureVariables: false`, measured where Apollo runs.
  const requests = await request.get(`${API}/entries/cursor`, {
    params: { type: 'request', paths: '/graphql', limit: 10 },
  });
  expect(((await requests.json()) as { data: unknown[] }).data).toEqual([]);

  await page.goto(`/graphql/${recorded!.id}`);
  const response = page.locator('#tabpanel-response');
  await expect(response).toContainText(
    'Not captured — captureResponse is off for the GraphQL watcher',
  );
  await expect(response).toContainText('Turn on watchers.graphql.captureResponse to record it.');
  await expect(response).not.toContainText('{}');
});
