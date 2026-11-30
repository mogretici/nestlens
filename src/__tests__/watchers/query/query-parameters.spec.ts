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
    data: { query: string; parameters?: unknown[]; source: string; dialect?: string } = {
      query: INSERT,
      parameters: VALUES,
      source: 'typeorm',
      dialect: 'postgres',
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

    it.each([
      ['production by default', 'production', { watchers: { query: true } }],
      [
        'development with captureParameters: false',
        'development',
        {
          watchers: { query: { captureParameters: false } },
        },
      ],
    ])('names captureParameters when it kept them out, in %s', async (_name, env, config) => {
      process.env.NODE_ENV = env;

      const payload = await record(config as NestLensConfig);

      expect(payload.notCaptured).toEqual([
        { field: 'parameters', option: 'watchers.query.captureParameters' },
      ]);
    });

    it('gives each entry a list of its own', async () => {
      process.env.NODE_ENV = 'production';
      const moduleRef = await Test.createTestingModule({
        imports: [DiscoveryModule],
        providers: [
          QueryWatcher,
          { provide: CollectorService, useValue: collector },
          { provide: NESTLENS_CONFIG, useValue: { watchers: { query: true } } },
        ],
      }).compile();
      const handle = (
        moduleRef.get(QueryWatcher) as unknown as {
          handleQuery: (data: unknown) => void;
        }
      ).handleQuery.bind(moduleRef.get(QueryWatcher));

      handle({ query: 'SELECT 1', duration: 1, source: 'typeorm' });
      handle({ query: 'SELECT 2', duration: 1, source: 'typeorm' });
      const [first, second] = collector.collect.mock.calls.map(
        ([, payload]) => payload as { notCaptured: unknown[] },
      );

      expect(first.notCaptured).not.toBe(second.notCaptured);
      first.notCaptured.pop();
      expect(second.notCaptured).toHaveLength(1);
    });

    it('lists nothing as not captured where they are recorded', async () => {
      process.env.NODE_ENV = 'development';

      const payload = await record({ watchers: { query: true } });

      expect(payload).not.toHaveProperty('notCaptured');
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

    it('keeps a LIMIT and an OFFSET, which are row counts, in a sensitive statement', async () => {
      const payload = await record(
        { watchers: { query: true } },
        {
          query: 'SELECT * FROM "user" WHERE lower("password") = lower($1) LIMIT $2 OFFSET $3',
          parameters: ['hunter2', 10, 20],
          source: 'typeorm',
        },
      );

      expect(payload.parameters).toEqual(['***REDACTED***', 10, 20]);
    });

    it('does not touch the parameters array the driver holds', async () => {
      const parameters = [...VALUES];

      await record({ watchers: { query: true } }, { query: INSERT, parameters, source: 'typeorm' });

      expect(parameters).toEqual(VALUES);
    });
  });

  /**
   * A placeholder no column is read beside, in a statement that names
   * something a masking term covers, is masked: `crypt($1, …)` beside
   * `"password"` was stored in the clear because the reader could not say
   * which column `$1` went to. A statement naming nothing sensitive keeps
   * its values, and a placeholder read beside a column follows that column.
   */
  describe('a placeholder no column is read beside', () => {
    const M = '***REDACTED***';

    beforeEach(() => {
      process.env.NODE_ENV = 'development';
    });

    it.each([
      [
        'inside a function call',
        `UPDATE "user" SET "password" = crypt($1, gen_salt('bf')) WHERE "id" = $2`,
        ['hunter2', 7],
        [M, 7],
      ],
      [
        'beside a function of the column',
        'SELECT * FROM "user" WHERE lower(password) = $1',
        ['hunter2'],
        [M],
      ],
      [
        'compared with a function of it',
        'SELECT * FROM "user" WHERE password = lower($1)',
        ['hunter2'],
        [M],
      ],
      ['behind a JSON key', "SELECT * FROM t WHERE data->>'password' = $1", ['hunter2'], [M]],
      [
        'in a row comparison',
        'SELECT * FROM t WHERE (email, password) = ($1, $2)',
        ['a@b.c', 'hunter2'],
        [M, M],
      ],
      [
        'in an INSERT … SELECT',
        'INSERT INTO "user" ("email", "password") SELECT $1, $2',
        ['a@b.c', 'hunter2'],
        [M, M],
      ],
      [
        'in an INSERT with no column list',
        'INSERT INTO "password_resets" VALUES ($1, $2)',
        [1, 'reset-code'],
        [M, M],
      ],
      [
        'in a CASE',
        'SELECT CASE WHEN "kind" = $1 THEN $2 ELSE "password" END FROM t',
        ['basic', 'hunter2'],
        ['basic', M],
      ],
      [
        'in a statement it cannot read',
        'SELECT * FROM t WHERE "password" = $1 AND "x" = ?',
        ['hunter2', 1],
        [M, M],
      ],
    ])('is masked %s', async (_shape, query, parameters, expected) => {
      const payload = await record(
        { watchers: { query: true } },
        { query, parameters, source: 'typeorm' },
      );

      expect(payload.parameters).toEqual(expected);
    });

    /**
     * The column says nothing and the table says everything: a reset code in
     * `"password_resets"."code"`, a key in `"api_keys"."value"`. Every value
     * of a statement whose table a term covers is masked.
     */
    it.each([
      ['SELECT * FROM "password_resets" WHERE "password_resets"."code" = $1', ['482913']],
      ['SELECT "id" FROM "public"."api_keys" WHERE "value" = $1', ['sk_live_abc']],
      ['UPDATE "refresh_tokens" SET "revoked" = $1 WHERE "hash" = $2', [true, 'h4sh']],
      ['INSERT INTO "user_secrets" ("kind", "value") VALUES ($1, $2)', ['totp', 'JBSWY3DP']],
      [
        'SELECT * FROM "user" u JOIN "password_resets" r ON r."userId" = u."id" WHERE r."code" = $1',
        ['482913'],
      ],
    ])('masks every value of a statement on a sensitive table: %s', async (query, parameters) => {
      const payload = await record(
        { watchers: { query: true } },
        { query, parameters, source: 'typeorm' },
      );

      expect(payload.parameters).toEqual(parameters.map(() => M));
    });

    it.each([
      ['a readable one', 'SELECT * FROM "orders" WHERE lower("status") = lower($1) LIMIT $2'],
      ['one it cannot read', 'SELECT * FROM "orders" WHERE "status" = $1 AND "x" = ?'],
    ])('keeps its value in a statement naming nothing sensitive: %s', async (_name, query) => {
      const payload = await record(
        { watchers: { query: true } },
        { query, parameters: ['paid', 20], source: 'typeorm' },
      );

      expect(payload.parameters).toEqual(['paid', 20]);
    });

    it('masks every value of a statement too long to read that names a sensitive column', async () => {
      const rows = Array.from({ length: 6_000 }, (_, row) => `($${row * 2 + 1}, $${row * 2 + 2})`);
      const values = Array.from({ length: 12_000 }, (_, i) => `v${i}`);

      const sensitive = await record(
        { watchers: { query: true } },
        {
          query: `INSERT INTO "user" ("name", "password") VALUES ${rows.join(', ')}`,
          parameters: values,
          source: 'typeorm',
        },
      );
      collector.collect.mockClear();
      const harmless = await record(
        { watchers: { query: true } },
        {
          query: `INSERT INTO "tag" ("name", "colour") VALUES ${rows.join(', ')}`,
          parameters: values,
          source: 'typeorm',
        },
      );

      expect(new Set(sensitive.parameters as unknown[])).toEqual(new Set([M]));
      expect(harmless.parameters).toEqual(values);
    });

    it("leaves a Prisma middleware's arguments, which have names of their own, to the collector", async () => {
      const payload = await record(
        { watchers: { query: true } },
        { query: 'PasswordReset.create', parameters: [{ data: { userId: 1 } }], source: 'prisma' },
      );

      expect(payload.parameters).toEqual([{ data: { userId: 1 } }]);
    });
  });
});
