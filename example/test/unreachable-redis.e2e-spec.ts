import './support/unreachable-redis-env';
import { afterAll, describe, expect, it } from 'vitest';
import { Test } from '@nestjs/testing';
import type { INestApplication } from '@nestjs/common';
import request from 'supertest';
import type { App } from 'supertest/types';
import { AppModule } from './../src/app.module';

/**
 * With `REDIS_URL` naming a Redis that is not there, the application still
 * starts and still stops, and says what is missing.
 *
 * A misconfigured or briefly unavailable Redis is not a reason for the shop to
 * be down. ioredis retries an unreachable server for ever, so anything awaited
 * on it during bootstrap or shutdown hangs: the invoice queue's drain held the
 * bootstrap for good, and the close took longer than 15 s.
 */

const BOOT_LIMIT_MS = 5_000;
const CLOSE_LIMIT_MS = 5_000;

interface WatcherStatus {
  type: string;
  state: string;
  reason: string;
}

describe('the example application with an unreachable Redis', () => {
  let app: INestApplication<App> | undefined;

  afterAll(async () => {
    await app?.close();
  });

  it('boots within a few seconds, and says job and redis are waiting', async () => {
    const started = Date.now();
    const moduleFixture = await Test.createTestingModule({
      imports: [AppModule],
    }).compile();
    app = moduleFixture.createNestApplication({ logger: false });
    await app.listen(0, '127.0.0.1');

    expect(Date.now() - started).toBeLessThan(BOOT_LIMIT_MS);

    const response = await request(app.getHttpServer())
      .get('/nestlens/__nestlens__/api/watchers')
      .expect(200);
    const byType = new Map(
      (response.body as { data: WatcherStatus[] }).data.map((w) => [w.type, w]),
    );

    expect(byType.get('job')).toMatchObject({ state: 'waiting' });
    expect(byType.get('job')?.reason).toContain('invoices');
    expect(byType.get('redis')).toMatchObject({ state: 'waiting' });
    expect(byType.get('redis')?.reason).toContain('not connected');
    for (const { reason } of byType.values()) {
      expect(reason).not.toContain('127.0.0.1');
    }
  }, 15_000);

  it('closes within a few seconds', async () => {
    const started = Date.now();

    await app?.close();
    app = undefined;

    expect(Date.now() - started).toBeLessThan(CLOSE_LIMIT_MS);
  }, 30_000);
});
