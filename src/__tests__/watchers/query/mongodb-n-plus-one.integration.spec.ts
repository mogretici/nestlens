/**
 * An N+1 in MongoDB commands: a lookup per item of a list, in one request.
 *
 * A MongoDB command is recorded as its shape with every value taken out —
 * `products.find({ sku: ? })` — so a find run once per order line is the same
 * shape each time, and is counted by the same rule as a SQL statement. The
 * cursor's own `getMore` round trips belong to one query and are not counted;
 * nor are a transaction's commit and abort.
 *
 * Skipped unless `MONGODB_URL` is set. Works in a database of its own and drops
 * it. The native driver here is 6 and Mongoose 9 brings 7: both keep the
 * request a command started in.
 */
import { describe, it, expect, beforeAll, afterAll } from 'vitest';
import { Controller, Get, Inject, INestApplication, Module } from '@nestjs/common';
import { NestFactory } from '@nestjs/core';
import { ExpressAdapter } from '@nestjs/platform-express';
import request from 'supertest';
import mongoose, { Connection, Schema } from 'mongoose';
import { MongoClient } from 'mongodb';
import { NestLensModule } from '../../../nestlens.module';
import { CollectorService } from '../../../core/collector.service';
import { STORAGE, StorageInterface } from '../../../core/storage/storage.interface';
import { Entry, NPlusOneFinding, QueryEntry, RequestEntry } from '../../../types';

const MONGODB_URL = process.env.MONGODB_URL;
const DATABASE = `nestlens_mongodb_n1_${process.pid}_${Date.now()}`;
const CONNECTION = 'DatabaseConnection';
const NATIVE = 'NATIVE_MONGO_CLIENT';

@Controller('shop')
class ShopController {
  constructor(
    @Inject(CONNECTION) private readonly connection: Connection,
    @Inject(NATIVE) private readonly native: MongoClient,
  ) {}

  private products() {
    return this.native.db(DATABASE).collection<{ sku: string; name: string }>('products');
  }

  async seed(): Promise<void> {
    await this.products().insertMany(
      Array.from({ length: 8 }, (_, i) => ({ sku: `s${i}`, name: `p${i}` })),
    );
  }

  /** The native driver: a product read per line. */
  @Get('native')
  async viaNative(): Promise<number> {
    let found = 0;
    for (let i = 0; i < 8; i += 1) {
      if (await this.products().findOne({ sku: `s${i}` })) found += 1;
    }
    return found;
  }

  /** Mongoose: the same loop through a model. */
  @Get('mongoose')
  async viaMongoose(): Promise<number> {
    const Product =
      this.connection.models.Product ??
      this.connection.model('Product', new Schema({ sku: String, name: String }), 'products');
    let found = 0;
    for (let i = 0; i < 8; i += 1) {
      if (await Product.findOne({ sku: `s${i}` }).lean()) found += 1;
    }
    return found;
  }

  /** One read, paged by the cursor: a find and its getMores. */
  @Get('cursor')
  async cursor(): Promise<number> {
    return (await this.products().find({}, { batchSize: 1 }).toArray()).length;
  }
}

@Module({
  imports: [
    NestLensModule.forRoot({
      watchers: { request: true, query: { nPlusOne: { minRepeats: 5, minTotalDuration: 0 } } },
    }),
  ],
  controllers: [ShopController],
  providers: [
    {
      provide: CONNECTION,
      useFactory: async (): Promise<Connection> =>
        mongoose
          .createConnection(`${MONGODB_URL}/${DATABASE}`, { monitorCommands: true })
          .asPromise(),
    },
    {
      provide: NATIVE,
      useFactory: async (): Promise<MongoClient> =>
        new MongoClient(MONGODB_URL as string, { monitorCommands: true }).connect(),
    },
  ],
})
class ShopModule {}

describe.skipIf(!MONGODB_URL)('N+1 detection over MongoDB commands', () => {
  let app: INestApplication;

  beforeAll(async () => {
    app = await NestFactory.create(ShopModule, new ExpressAdapter(), { logger: false });
    await app.listen(0, '127.0.0.1');
    await app.get(ShopController).seed();
  }, 30_000);

  afterAll(async () => {
    if (!app) return;
    await app.get<MongoClient>(NATIVE).db(DATABASE).dropDatabase();
    await app.get<Connection>(CONNECTION).close();
    await app.get<MongoClient>(NATIVE).close();
    await app.close();
  });

  const recorded = async (path: string): Promise<{ request: RequestEntry; entries: Entry[] }> => {
    await app.get(CollectorService).flush();
    await new Promise((resolve) => setTimeout(resolve, 30));
    const entries = await app.get<StorageInterface>(STORAGE).find({ limit: 1000 });
    const found = entries.find(
      (entry): entry is RequestEntry =>
        entry.type === 'request' && (entry as RequestEntry).payload.path === path,
    );
    if (!found) throw new Error(`no request for ${path}`);
    return { request: found, entries: entries.filter((e) => e.requestId === found.requestId) };
  };

  const tagsOf = (entry: Entry) => app.get<StorageInterface>(STORAGE).getEntryTags(entry.id!);

  it.each(['/shop/native', '/shop/mongoose'])(
    'names the find %s ran per line, and tags every run',
    async (path) => {
      await request(app.getHttpServer()).get(path).expect(200);
      const { request: entry, entries } = await recorded(path);

      expect(entry.payload.nPlusOne as NPlusOneFinding[]).toEqual([
        expect.objectContaining({ query: 'products.find({ sku: ? })', count: 8 }),
      ]);
      const finds = entries.filter(
        (e): e is QueryEntry =>
          e.type === 'query' && (e as QueryEntry).payload.query === 'products.find({ sku: ? })',
      );
      expect(finds).toHaveLength(8);
      for (const find of finds) expect(await tagsOf(find)).toContain('N+1');
    },
  );

  it("does not count a cursor's getMore round trips as repeats", async () => {
    await request(app.getHttpServer()).get('/shop/cursor').expect(200);
    const { request: entry, entries } = await recorded('/shop/cursor');

    const getMores = entries.filter(
      (e): e is QueryEntry =>
        e.type === 'query' && (e as QueryEntry).payload.query.includes('getMore'),
    );
    expect(getMores.length).toBeGreaterThanOrEqual(5);
    expect(entry.payload.nPlusOne).toBeUndefined();
  });
});
