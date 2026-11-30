/**
 * Where a query's parameters are not recorded, the values it ran with do not
 * reach storage by another way: not in the statement's own literals, not in
 * the value a failure quotes. Where they are recorded — development — the
 * statement and the error are kept as they were.
 */
import { describe, it, expect, beforeEach, afterEach, vi } from 'vitest';
import type { Mocked } from 'vitest';
import { Test } from '@nestjs/testing';
import { DiscoveryModule } from '@nestjs/core';
import { CollectorService } from '../../../core/collector.service';
import { NESTLENS_CONFIG, NestLensConfig } from '../../../nestlens.config';
import { QueryWatcher } from '../../../watchers/query/query.watcher';
import { NPlusOneDetector } from '../../../watchers/query/n-plus-one-detector';

const RAW = "SELECT * FROM users WHERE email = 'ada@example.com' AND age > 40 LIMIT 10";

describe('the values a query ran with, where parameters are not recorded', () => {
  let collector: Mocked<CollectorService>;
  const environment = process.env.NODE_ENV;

  const record = async (
    config: NestLensConfig,
    data: Record<string, unknown>,
  ): Promise<Record<string, unknown>> => {
    const moduleRef = await Test.createTestingModule({
      imports: [DiscoveryModule],
      providers: [
        QueryWatcher,
        { provide: CollectorService, useValue: collector },
        { provide: NESTLENS_CONFIG, useValue: config },
      ],
    }).compile();
    (moduleRef.get(QueryWatcher) as unknown as { handleQuery: (d: unknown) => void }).handleQuery({
      duration: 3,
      source: 'typeorm',
      ...data,
    });
    const [, payload] = collector.collect.mock.calls[0] ?? [];
    return payload as Record<string, unknown>;
  };

  beforeEach(() => {
    collector = { collect: vi.fn() } as unknown as Mocked<CollectorService>;
    process.env.NODE_ENV = 'production';
  });

  afterEach(() => {
    process.env.NODE_ENV = environment;
  });

  it('records the statement with its literals replaced, and says so', async () => {
    const payload = await record({ watchers: { query: true } }, { query: RAW });

    expect(payload.query).toBe('SELECT * FROM users WHERE email = ? AND age > ? LIMIT ?');
    expect(payload.literalsRemoved).toBe(true);
    expect(JSON.stringify(payload)).not.toContain('ada@example.com');
  });

  it('leaves a parameterised statement as it ran, and says nothing', async () => {
    const query = 'SELECT "User"."id" FROM "user" "User" WHERE "User"."email" = $1';
    const payload = await record(
      { watchers: { query: true } },
      { query, parameters: ['x'], dialect: 'postgres' },
    );

    expect(payload.query).toBe(query);
    expect(payload).not.toHaveProperty('literalsRemoved');
  });

  it.each([
    [
      new Error("Duplicate entry 'ada@example.com' for key 'users.email'"),
      "Duplicate entry '***REDACTED***' for key 'users.email'",
    ],
    [
      new Error('invalid input syntax for type integer: "forty-two"'),
      'invalid input syntax for type integer: "***REDACTED***"',
    ],
  ])('takes the value out of a failure: %s', async (error, expected) => {
    const payload = await record(
      { watchers: { query: true } },
      { query: 'INSERT INTO users (email) VALUES ($1)', parameters: ['x'], success: false, error },
    );

    expect(payload.error).toBe(expected);
  });

  it('takes it out with maskReplacement', async () => {
    const payload = await record(
      { security: { dataMasking: { maskReplacement: '[hidden]' } }, watchers: { query: true } },
      {
        query: 'SELECT 1',
        success: false,
        error: new Error('invalid input syntax for type uuid: "secret"'),
      },
    );

    expect(payload.error).toBe('invalid input syntax for type uuid: "[hidden]"');
  });

  it('keeps the statement and the error whole where parameters are recorded', async () => {
    process.env.NODE_ENV = 'development';

    const payload = await record(
      { watchers: { query: true } },
      {
        query: RAW,
        success: false,
        error: new Error("Duplicate entry 'ada@example.com' for key 'k'"),
      },
    );

    expect(payload.query).toBe(RAW);
    expect(payload).not.toHaveProperty('literalsRemoved');
    expect(payload.error).toBe("Duplicate entry 'ada@example.com' for key 'k'");
  });

  it("leaves a MongoDB command's shape, which has no values, as it is", async () => {
    const payload = await record(
      { watchers: { query: true } },
      { query: 'users.find({ age: ? })', source: 'mongodb' },
    );

    expect(payload.query).toBe('users.find({ age: ? })');
  });

  /**
   * The request's entry names each N+1 it ran by the statement's fingerprint,
   * which was read from the statement as it ran: on MySQL a quote inside a `#`
   * comment paired with the next one, and the email after it was printed.
   */
  it("names an N+1 on the request's entry without the values", async () => {
    const config: NestLensConfig = {
      watchers: { query: { nPlusOne: { minRepeats: 3, minTotalDuration: 0 } } },
    };
    const moduleRef = await Test.createTestingModule({
      imports: [DiscoveryModule],
      providers: [
        QueryWatcher,
        NPlusOneDetector,
        { provide: CollectorService, useValue: collector },
        { provide: NESTLENS_CONFIG, useValue: config },
      ],
    }).compile();
    const watcher = moduleRef.get(QueryWatcher) as unknown as { handleQuery: (d: unknown) => void };

    for (let i = 0; i < 4; i += 1) {
      watcher.handleQuery({
        query:
          "SELECT * FROM users # it's the lookup\nWHERE email = 'ada@example.com' AND token = \"sk_live_abc\"",
        duration: 1,
        source: 'typeorm',
        dialect: 'mysql',
        requestId: 'request-1',
      });
    }
    const findings = moduleRef.get(NPlusOneDetector).finish('request-1');

    expect(findings).toHaveLength(1);
    expect(JSON.stringify(findings)).not.toMatch(/ada|sk_live_abc|the lookup/);
  });
});
