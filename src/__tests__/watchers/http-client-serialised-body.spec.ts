/**
 * A body axios has already serialised is masked like one it has not.
 *
 * axios turns `data` into a string before its adapter runs, and the config its
 * response interceptors are handed carries that string. The watcher masked by
 * field name and a string has no fields, so an axios POST of
 * `{ password: '…' }` was recorded as `'{"password":"…"}'` — past the
 * watcher's `sensitiveRequestParams`, and past the collector too, which parses
 * a string only at the top of a body, not one inside an entry's field.
 *
 * Real axios, with an adapter that answers in-process: what is measured is the
 * config axios really hands the interceptors.
 */
import { describe, it, expect } from 'vitest';
import axios, { type AxiosAdapter } from 'axios';
import { CollectorService } from '../../core/collector.service';
import { NestLensConfig } from '../../nestlens.config';
import { HttpClientWatcher } from '../../watchers/http-client.watcher';
import { HttpClientEntry } from '../../types';

const SECRET = 'SECRET-VALUE';

const answer =
  (data: string, contentType: string): AxiosAdapter =>
  async (config) => ({
    data,
    status: 200,
    statusText: 'OK',
    headers: { 'content-type': contentType },
    config,
  });

const recorded = async (
  adapter: AxiosAdapter,
  send: (instance: ReturnType<typeof axios.create>) => Promise<unknown>,
): Promise<HttpClientEntry['payload']> => {
  const payloads: HttpClientEntry['payload'][] = [];
  const collector = {
    collect: async (_type: string, payload: HttpClientEntry['payload']) =>
      void payloads.push(payload),
  } as unknown as CollectorService;
  const config: NestLensConfig = {
    watchers: { httpClient: { enabled: true } },
  };
  const instance = axios.create({ adapter });
  const watcher = new HttpClientWatcher(collector, config, instance);
  watcher.onModuleInit();

  try {
    await send(instance);
  } finally {
    watcher.onModuleDestroy();
  }

  expect(payloads).toHaveLength(1);
  return payloads[0];
};

describe('an axios body that arrives as a string', () => {
  it('masks a JSON request body', async () => {
    const payload = await recorded(answer('{}', 'application/json'), (instance) =>
      instance.post('https://payments.test/charge', { user: 'ada', password: SECRET }),
    );

    expect(payload.requestBody).toEqual({ user: 'ada', password: '***REDACTED***' });
  });

  it('masks a form request body', async () => {
    const payload = await recorded(answer('{}', 'application/json'), (instance) =>
      instance.post(
        'https://payments.test/login',
        new URLSearchParams({ user: 'ada', password: SECRET }),
      ),
    );

    expect(payload.requestBody).toEqual({ user: 'ada', password: '***REDACTED***' });
  });

  it('masks a response body axios left as text', async () => {
    const payload = await recorded(
      answer(JSON.stringify({ access_token: SECRET, scope: 'read' }), 'application/json'),
      (instance) => instance.get('https://auth.test/token', { responseType: 'text' }),
    );

    expect(payload.responseBody).toEqual({ access_token: '***REDACTED***', scope: 'read' });
  });

  it('keeps text that is not JSON as it came', async () => {
    const payload = await recorded(answer('plain words', 'text/plain'), (instance) =>
      instance.post('https://notes.test/', 'hello there', {
        headers: { 'content-type': 'text/plain' },
      }),
    );

    expect(payload.requestBody).toBe('hello there');
    expect(payload.responseBody).toBe('plain words');
  });
});
