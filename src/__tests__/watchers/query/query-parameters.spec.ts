/**
 * What a query entry keeps of the values a statement was run with.
 *
 * Parameters were recorded as the application sent them, everywhere: a
 * password hash in an INSERT, an email in a lookup, on production as in
 * development, and no masking term could reach them because they have no
 * names (CekuApp, 0.21.0). OpenTelemetry's database conventions keep the
 * parameterised statement and leave the values out unless an operator opts
 * in (`db.query.parameter.<key>`, Opt-In); Sentry's SDKs do the same.
 *
 * So: recorded where a plan may be asked for by default — `development`,
 * `local`, `test` — and not elsewhere unless `captureParameters: true`; and
 * where they are recorded, a value bound to a column a masking term names is
 * masked.
 */
import { describe, it, expect, beforeEach, afterEach, vi } from 'vitest';
import type { Mocked } from 'vitest';
import { Test } from '@nestjs/testing';
import { DiscoveryModule } from '@nestjs/core';
import { CollectorService } from '../../../core/collector.service';
import { NESTLENS_CONFIG, NestLensConfig } from '../../../nestlens.config';
import { QueryWatcher } from '../../../watchers/query/query.watcher';

const INSERT = 'INSERT INTO "user"("email", "password", "name") VALUES ($1, $2, $3)';
const VALUES = ['ada@example.com', '$2b$10$hashhashhash', 'Ada'];

describe('query parameters', () => {
  let collector: Mocked<CollectorService>;
  const environment = process.env.NODE_ENV;

  const record = async (
    config: NestLensConfig,
    data: { query: string; parameters?: unknown[]; source: string } = {
      query: INSERT,
      parameters: VALUES,
      source: 'typeorm',
    },
  ): Promise<Record<string, unknown>> => {
    const moduleRef = await Test.createTestingModule({
      imports: [DiscoveryModule],
      providers: [
        QueryWatcher,
        { provide: CollectorService, useValue: collector },
        { provide: NESTLENS_CONFIG, useValue: config },
      ],
    }).compile();
    const watcher = moduleRef.get(QueryWatcher);

    (watcher as unknown as { handleQuery: (data: unknown) => void }).handleQuery({
      duration: 3,
      ...data,
    });

    const [, payload] = collector.collect.mock.calls[0] ?? [];
    return payload as Record<string, unknown>;
  };

  beforeEach(() => {
    collector = { collect: vi.fn() } as unknown as Mocked<CollectorService>;
  });

  afterEach(() => {
    process.env.NODE_ENV = environment;
    delete process.env.APP_ENV;
  });

  describe('whether they are recorded', () => {
    it.each(['production', 'staging'])('leaves them out in %s by default', async (name) => {
      process.env.NODE_ENV = name;

      const payload = await record({ watchers: { query: true } });

      expect(payload.query).toBe(INSERT);
      expect(payload).not.toHaveProperty('parameters');
      expect(JSON.stringify(payload)).not.toContain('ada@example.com');
    });

    it.each(['development', 'local', 'test'])('records them in %s by default', async (name) => {
      process.env.NODE_ENV = name;

      const payload = await record({ watchers: { query: true } });

      expect(payload.parameters).toEqual(['ada@example.com', '***REDACTED***', 'Ada']);
    });

    it('records them with NODE_ENV unset, as development', async () => {
      delete process.env.NODE_ENV;

      const payload = await record({ watchers: { query: true } });

      expect(payload.parameters).toHaveLength(3);
    });

    it('reads the environment from authorization.environmentVariable', async () => {
      process.env.NODE_ENV = 'development';
      process.env.APP_ENV = 'production';

      const payload = await record({
        authorization: { environmentVariable: 'APP_ENV' },
        watchers: { query: true },
      });

      expect(payload).not.toHaveProperty('parameters');
    });

    it('records them in production with captureParameters: true', async () => {
      process.env.NODE_ENV = 'production';

      const payload = await record({ watchers: { query: { captureParameters: true } } });

      expect(payload.parameters).toEqual(['ada@example.com', '***REDACTED***', 'Ada']);
    });

    it('leaves them out in development with captureParameters: false', async () => {
      process.env.NODE_ENV = 'development';

      const payload = await record({ watchers: { query: { captureParameters: false } } });

      expect(payload).not.toHaveProperty('parameters');
    });

    it("leaves out a MongoDB command's document, which holds its values", async () => {
      process.env.NODE_ENV = 'production';

      const payload = await record(
        { watchers: { query: true } },
        {
          query: 'users.find({ email: ? })',
          parameters: [{ find: 'users', filter: { email: 'ada@example.com' } }],
          source: 'mongodb',
        },
      );

      expect(payload.query).toBe('users.find({ email: ? })');
      expect(payload).not.toHaveProperty('parameters');
    });
  });

  describe('masking by the column a value is bound to', () => {
    beforeEach(() => {
      process.env.NODE_ENV = 'development';
    });

    it('masks a value bound to a column the built-in terms name', async () => {
      const payload = await record({ watchers: { query: true } });

      expect(payload.parameters).toEqual(['ada@example.com', '***REDACTED***', 'Ada']);
    });

    it('masks by security.dataMasking.sensitiveParams, with its replacement', async () => {
      const payload = await record({
        security: { dataMasking: { sensitiveParams: ['email'], maskReplacement: '[hidden]' } },
        watchers: { query: true },
      });

      expect(payload.parameters).toEqual(['[hidden]', '[hidden]', 'Ada']);
    });

    it('masks only what a replace list names', async () => {
      const payload = await record({
        security: { dataMasking: { sensitiveParams: { replace: ['name'] } } },
        watchers: { query: true },
      });

      expect(payload.parameters).toEqual([
        'ada@example.com',
        '$2b$10$hashhashhash',
        '***REDACTED***',
      ]);
    });

    it('masks a Prisma lookup', async () => {
      const payload = await record(
        { watchers: { query: true } },
        {
          query:
            'SELECT "public"."Session"."id" FROM "public"."Session" WHERE ("public"."Session"."refreshToken" = $1 AND 1=1) LIMIT $2 OFFSET $3',
          parameters: ['rt_live_abc', 1, 0],
          source: 'prisma',
        },
      );

      expect(payload.parameters).toEqual(['***REDACTED***', 1, 0]);
    });

    it('leaves a value the statement names no column for as it was', async () => {
      const payload = await record(
        { watchers: { query: true } },
        {
          query: 'SELECT * FROM "user" WHERE lower("password") = lower($1)',
          parameters: ['hunter2'],
          source: 'typeorm',
        },
      );

      expect(payload.parameters).toEqual(['hunter2']);
    });

    it('does not touch the parameters array the driver holds', async () => {
      const parameters = [...VALUES];

      await record({ watchers: { query: true } }, { query: INSERT, parameters, source: 'typeorm' });

      expect(parameters).toEqual(VALUES);
    });
  });
});
