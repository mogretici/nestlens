/**
 * MongoDB's duplicate-key error, on a real server, where query parameters are
 * not recorded.
 *
 * `E11000 duplicate key error collection: … dup key: { email: "…" }` printed
 * the value the insert clashed on, and it reached the entry's `error` whole:
 * the command's document was left out and the same value stored beside it.
 *
 * Skipped unless `MONGODB_URL` is set; works in a database of its own and
 * drops it afterwards.
 */
import { describe, it, expect, beforeAll, afterAll } from 'vitest';
import { Module } from '@nestjs/common';
import { Test, TestingModule } from '@nestjs/testing';
import { MongoClient } from 'mongodb';
import { NestLensModule } from '../../../nestlens.module';
import { CollectorService } from '../../../core/collector.service';
import { STORAGE } from '../../../core/storage';
import { QueryEntry } from '../../../types';

const MONGODB_URL = process.env.MONGODB_URL;
const DATABASE = `nestlens_mongodb_values_test_${process.pid}_${Date.now()}`;
const NATIVE = 'NATIVE_MONGO_CLIENT';
const EMAIL = 'ada@example.com';

@Module({
  imports: [NestLensModule.forRoot({ watchers: { query: { captureParameters: false } } })],
  providers: [
    {
      provide: NATIVE,
      useFactory: async (): Promise<MongoClient> =>
        new MongoClient(MONGODB_URL as string, { monitorCommands: true }).connect(),
    },
  ],
})
class ValuesModule {}

describe.skipIf(!MONGODB_URL)("MongoDB's duplicate key, without parameters", () => {
  let moduleRef: TestingModule;
  let client: MongoClient;

  beforeAll(async () => {
    moduleRef = await Test.createTestingModule({ imports: [ValuesModule] }).compile();
    await moduleRef.init();
    client = moduleRef.get<MongoClient>(NATIVE);
    const users = client.db(DATABASE).collection('users');
    await users.createIndex({ email: 1 }, { unique: true });
    await users.createIndex({ tenant: 1, name: 1 }, { unique: true });
    await users.insertOne({ email: EMAIL, tenant: 7, name: 'Lovelace, Ada' });
  });

  afterAll(async () => {
    await client?.db(DATABASE).dropDatabase();
    await client?.close();
    await moduleRef?.close();
  });

  it('keeps the index and the field names, and none of the values', async () => {
    const users = client.db(DATABASE).collection('users');
    await expect(users.insertOne({ email: EMAIL, tenant: 1, name: 'x' })).rejects.toThrow();
    await expect(
      users.insertOne({ email: 'other@example.com', tenant: 7, name: 'Lovelace, Ada' }),
    ).rejects.toThrow();

    await moduleRef.get(CollectorService).flush();
    const storage = moduleRef.get(STORAGE) as unknown as {
      find: (filter: { type: string; limit?: number }) => Promise<QueryEntry[]>;
    };
    const errors = (await storage.find({ type: 'query', limit: 100 })).flatMap((entry) =>
      entry.payload.error ? [entry.payload.error] : [],
    );

    expect(errors).toEqual(
      expect.arrayContaining([
        expect.stringContaining('index: email_1 dup key: { email: ***REDACTED*** }'),
        expect.stringContaining(
          'index: tenant_1_name_1 dup key: { tenant: ***REDACTED***, name: ***REDACTED*** }',
        ),
      ]),
    );
    expect(JSON.stringify(errors)).not.toMatch(/ada@example\.com|Lovelace/);
  });
});
