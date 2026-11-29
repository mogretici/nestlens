/**
 * One string for a masked value, in every watcher, and the configured one.
 *
 * The collector wrote `***REDACTED***` — or `maskReplacement` — while the
 * watchers that mask before it each wrote their own: GraphQL `***`, the HTTP
 * client `********`, Redis `***MASKED***`, and the request watcher `***` for
 * a header. A reader searching entries for what was masked had four strings
 * to know, and `maskReplacement` reached none of the watchers.
 */
import { describe, it, expect, vi } from 'vitest';
import type { ModuleRef } from '@nestjs/core';
import { CollectorService } from '../../core/collector.service';
import { DataMaskerService } from '../../core/data-masker.service';
import { DEFAULT_MASK_REPLACEMENT } from '../../core/mask-replacement';
import { NestLensConfig } from '../../nestlens.config';
import { HttpClientWatcher } from '../../watchers/http-client.watcher';
import { RedisWatcher } from '../../watchers/redis.watcher';
import { GraphQLWatcher } from '../../watchers/graphql/graphql.watcher';
import {
  sanitizeResponse,
  sanitizeVariables,
} from '../../watchers/graphql/utils/variable-sanitizer';

const configWith = (maskReplacement?: string, watchers: NestLensConfig['watchers'] = {}) =>
  ({
    security: { dataMasking: maskReplacement ? { maskReplacement } : {} },
    watchers,
  }) as NestLensConfig;

const recordedHttpCall = async (config: NestLensConfig): Promise<Record<string, unknown>> => {
  const entries: Record<string, unknown>[] = [];
  const collector = {
    collect: async (_type: string, payload: Record<string, unknown>) => void entries.push(payload),
    collectImmediate: async () => null,
  } as unknown as CollectorService;
  const watcher = new HttpClientWatcher(collector, config, undefined);

  (
    watcher as unknown as {
      collectEntry: (
        call: unknown,
        status?: number,
        headers?: Record<string, unknown>,
        data?: unknown,
      ) => void;
    }
  ).collectEntry(
    {
      method: 'POST',
      url: 'https://api.test/login',
      data: { password: 'p' },
      headers: { AccessKey: 'k' },
    },
    200,
    {},
    { access_token: 't' },
  );
  await new Promise((resolve) => setTimeout(resolve, 20));

  return entries[0];
};

const recordedRedisResult = async (config: NestLensConfig): Promise<unknown> => {
  const collect = vi.fn();
  const client = { get: vi.fn().mockResolvedValue('hunter2') };
  const watcher = new RedisWatcher({ collect } as unknown as CollectorService, config, client);
  watcher.onModuleInit();

  await client.get('user:password');
  await new Promise((resolve) => setTimeout(resolve, 0));

  return (collect.mock.calls[0][1] as { result: unknown }).result;
};

describe('what a masked value is recorded as', () => {
  it('is one string by default, in the collector and every watcher that masks first', async () => {
    const config = configWith(undefined, {
      httpClient: { enabled: true, sensitiveHeaders: ['accesskey'] },
      redis: true,
    });

    expect(new DataMaskerService().getMaskReplacement()).toBe('***REDACTED***');
    expect(DEFAULT_MASK_REPLACEMENT).toBe('***REDACTED***');
    expect(await recordedHttpCall(config)).toMatchObject({
      requestHeaders: { AccessKey: '***REDACTED***' },
      requestBody: { password: '***REDACTED***' },
      responseBody: { access_token: '***REDACTED***' },
    });
    expect(await recordedRedisResult(config)).toBe('***REDACTED***');
    expect(sanitizeVariables({ password: 'p' }, ['password'])).toEqual({
      password: '***REDACTED***',
    });
  });

  it('is the configured maskReplacement, wherever NestLens masks', async () => {
    const config = configWith('[hidden]', {
      httpClient: { enabled: true, sensitiveHeaders: ['accesskey'] },
      redis: true,
      graphql: true,
    });

    expect(await recordedHttpCall(config)).toMatchObject({
      requestHeaders: { AccessKey: '[hidden]' },
      requestBody: { password: '[hidden]' },
      responseBody: { access_token: '[hidden]' },
    });
    expect(await recordedRedisResult(config)).toBe('[hidden]');

    const graphql = new GraphQLWatcher(
      { collect: vi.fn() } as unknown as CollectorService,
      config,
      {} as ModuleRef,
    );
    const resolved = (graphql as unknown as { config: { maskReplacement: string } }).config;
    expect(resolved.maskReplacement).toBe('[hidden]');
    expect(sanitizeVariables({ password: 'p' }, ['password'], resolved.maskReplacement)).toEqual({
      password: '[hidden]',
    });
    expect(
      sanitizeResponse({ token: 't' }, ['token'], 64 * 1024, resolved.maskReplacement),
    ).toEqual({ token: '[hidden]' });
  });
});
