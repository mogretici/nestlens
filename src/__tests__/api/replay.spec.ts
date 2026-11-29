/**
 * Request replay, below the HTTP layer: what the tool list says about it, and
 * the servers it refuses to hand a request to.
 *
 * The behaviour over real HTTP, on both platforms, is in
 * `integration/request-replay.integration.spec.ts`.
 */
import { describe, it, expect } from 'vitest';
import { createServer as createHttpsServer } from 'https';
import { createServer as createHttp2Server } from 'http2';
import { createServer as createHttpServer } from 'http';
import type { ApplicationConfig, HttpAdapterHost } from '@nestjs/core';
import { NestLensApiController } from '../../api/api.controller';
import { DataMaskerService } from '../../core/data-masker.service';
import { ReplayService } from '../../core/replay/replay.service';
import type { StorageInterface } from '../../core/storage';
import { NestLensApiException } from '../../api/exceptions';
import { checkReplayPath, prepareHeaders } from '../../core/replay/replay-request';
import { Entry } from '../../types';

const manifest = async () => {
  const api = Object.create(NestLensApiController.prototype) as NestLensApiController;
  return (await api.getTools()).data.tools;
};

const recorded: Entry = {
  id: 7,
  type: 'request',
  payload: {
    method: 'GET',
    url: '/orders',
    path: '/orders',
    query: {},
    params: {},
    headers: { host: 'localhost:3000' },
    statusCode: 200,
    duration: 3,
  },
};

const serviceOn = (server: unknown): ReplayService =>
  new ReplayService(
    { replay: { enabled: true } },
    { findById: async () => recorded } as unknown as StorageInterface,
    new DataMaskerService(),
    { httpAdapter: { getHttpServer: () => server } } as unknown as HttpAdapterHost,
    { getGlobalPrefix: () => '' } as unknown as ApplicationConfig,
  );

describe('request replay as a tool', () => {
  it('is a change, and one that cannot be undone, so nestlens-mcp needs --allow-write', async () => {
    const tool = (await manifest()).find((candidate) => candidate.name === 'replay_request');

    expect(tool).toMatchObject({
      method: 'POST',
      path: '/replay',
      mutates: true,
      destructive: true,
    });
    expect(tool!.parameters.map((parameter) => parameter.name).sort()).toEqual([
      'body',
      'entryId',
      'headers',
      'method',
      'path',
    ]);
    expect(tool!.parameters.find((parameter) => parameter.name === 'body')).toMatchObject({
      in: 'body',
      maxLength: 64 * 1024,
    });
    expect(tool!.parameters.find((parameter) => parameter.name === 'headers')).toMatchObject({
      type: 'array',
      maxItems: 100,
    });
  });

  it('reports its status read-only', async () => {
    const tool = (await manifest()).find((candidate) => candidate.name === 'get_replay_status');

    expect(tool).toMatchObject({ method: 'GET', path: '/replay/status', mutates: false });
  });
});

describe('the server a replay is handed to', () => {
  const statusOf = async (server: unknown): Promise<number> => {
    try {
      await serviceOn(server).replay({ entryId: 7, method: 'GET', path: '/orders' });
    } catch (error) {
      if (error instanceof NestLensApiException) return error.getStatus();
      throw error;
    }
    return 200;
  };

  it('refuses an HTTPS server, whose connections it cannot hand a plain request', async () => {
    expect(await statusOf(createHttpsServer({}))).toBe(503);
  });

  it('refuses an HTTP/2 server', async () => {
    expect(await statusOf(createHttp2Server())).toBe(503);
  });

  it('refuses an application with no HTTP server', async () => {
    expect(await statusOf(undefined)).toBe(503);
  });

  it('takes a plain HTTP server that is not even listening', async () => {
    const server = createHttpServer((_req, res) => res.end('ok'));

    expect(await statusOf(server)).toBe(200);
  });
});

describe('the path a replay may ask for', () => {
  it('keeps a path and its query exactly as written', () => {
    expect(checkReplayPath('/orders/7?expand=lines&x=%20y', '/nestlens', '')).toBe(
      '/orders/7?expand=lines&x=%20y',
    );
  });

  it('refuses NestLens under a global prefix', () => {
    expect(() =>
      checkReplayPath('/api/nestlens/__nestlens__/api/entries', '/nestlens', 'api'),
    ).toThrow('NestLens itself');
  });

  it('refuses the API when NestLens is mounted at the root', () => {
    expect(() => checkReplayPath('/__nestlens__/api/entries', '', '')).toThrow('NestLens itself');
  });

  // Express matches routes case-insensitively unless `caseSensitive` is set.
  it.each([
    ['/NESTLENS/__nestlens__/api/entries', '/nestlens', ''],
    ['/NestLens/__NESTLENS__/api/entries', '/nestlens', ''],
    ['/__NESTLENS__/api/entries', '', ''],
    ['/API/NestLens/__nestlens__/api/entries', '/nestlens', 'api'],
    ['/%4EESTLENS/__nestlens__/api/entries', '/nestlens', ''],
  ])('refuses NestLens in another case: %s', (path, mount, prefix) => {
    expect(() => checkReplayPath(path, mount, prefix)).toThrow('NestLens itself');
  });

  it('still lets a path that only resembles NestLens through', () => {
    expect(checkReplayPath('/NESTLENS-admin/x', '/nestlens', '')).toBe('/NESTLENS-admin/x');
  });

  it('refuses a path a URL parser would rewrite', () => {
    expect(() => checkReplayPath('/orders/{id}', '/nestlens', '')).toThrow('percent-encode');
  });
});

describe('the headers a replay sends', () => {
  it('keeps a repeated header as two values, in order', () => {
    expect(prepareHeaders(['Accept: a', 'X-A: 1', 'x-a: 2']).headers).toEqual([
      ['accept', 'a'],
      ['x-a', '1'],
      ['x-a', '2'],
    ]);
  });

  it('strips any Proxy- header, not only the ones it names', () => {
    expect(prepareHeaders(['Proxy-Anything: x']).stripped.map((header) => header.name)).toEqual([
      'proxy-anything',
    ]);
  });
});
