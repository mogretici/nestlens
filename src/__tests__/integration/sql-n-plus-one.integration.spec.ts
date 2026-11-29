/**
 * An N+1 in a real application: TypeORM on better-sqlite3, behind HTTP.
 *
 * A handler reads a list and then one row per item of it, which is the shape
 * every N+1 has. The request's entry has to say which statement it ran over
 * and over, the runs of that statement have to carry `N+1` and nothing else in
 * the request may, and overlapping requests that each stay under the
 * threshold must not be added together.
 */
import { describe, it, expect, beforeAll, afterAll, vi } from 'vitest';
import 'reflect-metadata';
import { Controller, Get, INestApplication, Injectable, Module, Param } from '@nestjs/common';
import { NestFactory } from '@nestjs/core';
import { ExpressAdapter } from '@nestjs/platform-express';
import { InjectRepository, TypeOrmModule } from '@nestjs/typeorm';
import { Column, Entity, PrimaryGeneratedColumn, Repository } from 'typeorm';
import request from 'supertest';
import { NestLensModule } from '../../nestlens.module';
import { CollectorService } from '../../core/collector.service';
import { STORAGE, StorageInterface } from '../../core/storage/storage.interface';
import { DEFAULT_CONFIG, NESTLENS_API_PREFIX } from '../../nestlens.config';
import { toBaseHref } from '../../api/route-path';
import { Entry, NPlusOneFinding, QueryEntry, RequestEntry } from '../../types';

@Entity()
class Product {
  @PrimaryGeneratedColumn()
  id!: number;

  @Column()
  name!: string;
}

@Entity()
class LineItem {
  @PrimaryGeneratedColumn()
  id!: number;

  @Column()
  productId!: number;
}

const sleep = (ms: number) => new Promise((resolve) => setTimeout(resolve, ms));

@Injectable()
class Catalogue {
  constructor(
    @InjectRepository(Product) private readonly products: Repository<Product>,
    @InjectRepository(LineItem) private readonly items: Repository<LineItem>,
  ) {}

  async seed(): Promise<void> {
    const saved = await this.products.save(
      Array.from({ length: 8 }, (_, i) => this.products.create({ name: `p${i}` })),
    );
    await this.items.save(saved.map((product) => this.items.create({ productId: product.id })));
  }

  /** One query for the list, then one per item: the N+1. */
  async itemsOneByOne(): Promise<string[]> {
    const items = await this.items.find({ order: { id: 'ASC' } });
    const names: string[] = [];
    for (const item of items) {
      const product = await this.products.findOneBy({ id: item.productId });
      names.push(product?.name ?? '');
    }
    return names;
  }

  /** The same lookups, three of them, with a pause between, so two requests interleave. */
  async threeLookups(): Promise<void> {
    for (let id = 1; id <= 3; id += 1) {
      await this.products.findOneBy({ id });
      await sleep(5);
    }
  }

  async allAtOnce(): Promise<number> {
    return (await this.products.find()).length;
  }
}

@Controller('shop')
class ShopController {
  constructor(private readonly catalogue: Catalogue) {}

  @Get('n-plus-one')
  nPlusOne(): Promise<string[]> {
    return this.catalogue.itemsOneByOne();
  }

  @Get('three/:label')
  three(@Param('label') _label: string): Promise<void> {
    return this.catalogue.threeLookups();
  }

  @Get('joined')
  joined(): Promise<number> {
    return this.catalogue.allAtOnce();
  }
}

@Module({
  imports: [
    NestLensModule.forRoot({
      watchers: {
        request: true,
        // A local database answers in under a millisecond.
        query: { nPlusOne: { minRepeats: 5, minTotalDuration: 0 } },
      },
    }),
    TypeOrmModule.forRoot({
      type: 'better-sqlite3',
      database: ':memory:',
      entities: [Product, LineItem],
      synchronize: true,
    }),
    TypeOrmModule.forFeature([Product, LineItem]),
  ],
  controllers: [ShopController],
  providers: [Catalogue],
})
class ShopModule {}

const API = `${toBaseHref(DEFAULT_CONFIG.path)}/${NESTLENS_API_PREFIX}/api`;

describe('SQL N+1 detection (TypeORM, real HTTP)', () => {
  vi.setConfig({ testTimeout: 30_000, hookTimeout: 30_000 });

  let app: INestApplication;
  let storage: StorageInterface;

  beforeAll(async () => {
    app = await NestFactory.create(ShopModule, new ExpressAdapter(), { logger: false });
    await app.listen(0, '127.0.0.1');
    storage = app.get<StorageInterface>(STORAGE);
    await app.get(Catalogue).seed();
  });

  afterAll(async () => {
    await app?.close();
  });

  /** Waits for the buffer to be written and for the tags that follow a save. */
  const settle = async (): Promise<void> => {
    await app.get(CollectorService).flush();
    await sleep(20);
  };

  const requestFor = async (path: string): Promise<{ request: RequestEntry; entries: Entry[] }> => {
    const entries = await storage.find({ limit: 1000 });
    const found = entries.find(
      (entry): entry is RequestEntry =>
        entry.type === 'request' && (entry as RequestEntry).payload.path === path,
    );
    if (!found?.requestId) throw new Error(`no request entry for ${path}`);
    return {
      request: found,
      entries: entries.filter((entry) => entry.requestId === found.requestId),
    };
  };

  const tagsOf = async (entry: Entry): Promise<string[]> => storage.getEntryTags(entry.id!);

  it('names the statement a request ran once per item, and tags every run of it', async () => {
    await request(app.getHttpServer()).get('/shop/n-plus-one').expect(200);
    await settle();

    const { request: recorded, entries } = await requestFor('/shop/n-plus-one');
    const findings = recorded.payload.nPlusOne as NPlusOneFinding[];

    expect(findings).toHaveLength(1);
    expect(findings[0].count).toBe(8);
    expect(findings[0].query).toMatch(/^select .* from "product" .* where .*"id" = \?/);
    expect(await tagsOf(recorded)).toContain('N+1');

    const queries = entries.filter((entry): entry is QueryEntry => entry.type === 'query');
    const lookups = queries.filter((entry) => entry.payload.query.includes('"product"'));
    const list = queries.filter((entry) => entry.payload.query.includes('"line_item"'));

    expect(lookups).toHaveLength(8);
    for (const lookup of lookups) expect(await tagsOf(lookup)).toContain('N+1');
    expect(list.length).toBeGreaterThan(0);
    for (const other of list) expect(await tagsOf(other)).not.toContain('N+1');
  });

  it('finds nothing in a request that read everything at once', async () => {
    await request(app.getHttpServer()).get('/shop/joined').expect(200);
    await settle();

    const { request: recorded, entries } = await requestFor('/shop/joined');

    expect(recorded.payload.nPlusOne).toBeUndefined();
    expect(await tagsOf(recorded)).not.toContain('N+1');
    for (const entry of entries) expect(await tagsOf(entry)).not.toContain('N+1');
  });

  it('does not add up overlapping requests that each stay under the threshold', async () => {
    await Promise.all([
      request(app.getHttpServer()).get('/shop/three/a').expect(200),
      request(app.getHttpServer()).get('/shop/three/b').expect(200),
    ]);
    await settle();

    for (const path of ['/shop/three/a', '/shop/three/b']) {
      const { request: recorded, entries } = await requestFor(path);
      expect(entries.filter((entry) => entry.type === 'query')).toHaveLength(3);
      expect(recorded.payload.nPlusOne).toBeUndefined();
      for (const entry of entries) expect(await tagsOf(entry)).not.toContain('N+1');
    }
  });

  it('narrows the queries and requests lists to N+1s', async () => {
    const { request: recorded } = await requestFor('/shop/n-plus-one');

    const queries = await request(app.getHttpServer())
      .get(`${API}/queries`)
      .query({ nPlusOne: 'true', requestId: recorded.requestId })
      .expect(200);
    expect(queries.body.data).toHaveLength(8);

    const requests = await request(app.getHttpServer())
      .get(`${API}/requests`)
      .query({ nPlusOne: 'true' })
      .expect(200);
    expect(requests.body.data.map((entry: RequestEntry) => entry.payload.path)).toEqual([
      '/shop/n-plus-one',
    ]);

    const cursor = await request(app.getHttpServer())
      .get(`${API}/entries/cursor`)
      .query({ type: 'query', tags: 'N+1', requestId: recorded.requestId })
      .expect(200);
    expect(cursor.body.data).toHaveLength(8);
  });
});
