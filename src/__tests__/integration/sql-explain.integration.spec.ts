/**
 * `GET queries/:id/explain` in a real application: TypeORM on better-sqlite3,
 * behind HTTP and behind NestLensGuard.
 *
 * A request asks by entry id, never with SQL; what it gets is the plan of a
 * SELECT this application ran and NestLens recorded, from the DataSource that
 * ran it. Everything else is refused before the database hears of it, and the
 * route answers only to whom the rest of the API answers.
 */
import { describe, it, expect, beforeAll, afterAll, afterEach, vi } from 'vitest';
import 'reflect-metadata';
import { Controller, Get, INestApplication, Injectable, Module } from '@nestjs/common';
import { NestFactory } from '@nestjs/core';
import { ExpressAdapter } from '@nestjs/platform-express';
import { InjectRepository, TypeOrmModule } from '@nestjs/typeorm';
import { Column, Entity, PrimaryGeneratedColumn, Repository } from 'typeorm';
import request from 'supertest';
import { NestLensModule } from '../../nestlens.module';
import { CollectorService } from '../../core/collector.service';
import { STORAGE, StorageInterface } from '../../core/storage/storage.interface';
import { DEFAULT_CONFIG, NESTLENS_API_PREFIX, NestLensConfig } from '../../nestlens.config';
import { toBaseHref } from '../../api/route-path';
import { QueryEntry } from '../../types';

@Entity()
class Book {
  @PrimaryGeneratedColumn()
  id!: number;

  @Column()
  title!: string;
}

@Injectable()
class Library {
  constructor(@InjectRepository(Book) private readonly books: Repository<Book>) {}

  async seed(): Promise<void> {
    await this.books.save([{ title: 'a' }, { title: 'b' }]);
  }

  byTitle(title: string): Promise<Book | null> {
    return this.books.findOneBy({ title });
  }
}

@Controller('library')
class LibraryController {
  constructor(private readonly library: Library) {}

  @Get('find')
  find(): Promise<Book | null> {
    return this.library.byTitle('a');
  }
}

const API = `${toBaseHref(DEFAULT_CONFIG.path)}/${NESTLENS_API_PREFIX}/api`;

const boot = async (config: NestLensConfig): Promise<INestApplication> => {
  @Module({
    imports: [
      NestLensModule.forRoot(config),
      TypeOrmModule.forRoot({
        type: 'better-sqlite3',
        database: ':memory:',
        entities: [Book],
        synchronize: true,
      }),
      TypeOrmModule.forFeature([Book]),
    ],
    controllers: [LibraryController],
    providers: [Library],
  })
  class LibraryModule {}

  const app = await NestFactory.create(LibraryModule, new ExpressAdapter(), { logger: false });
  await app.listen(0, '127.0.0.1');
  await app.get(Library).seed();
  return app;
};

const queriesOf = async (app: INestApplication): Promise<QueryEntry[]> => {
  await app.get(CollectorService).flush();
  return (await app
    .get<StorageInterface>(STORAGE)
    .find({ type: 'query', limit: 1000 })) as QueryEntry[];
};

describe('GET queries/:id/explain (TypeORM on better-sqlite3, real HTTP)', () => {
  vi.setConfig({ testTimeout: 30_000, hookTimeout: 30_000 });

  let app: INestApplication;

  beforeAll(async () => {
    app = await boot({ watchers: { request: true, query: true } });
    await request(app.getHttpServer()).get('/library/find').expect(200);
  });

  afterAll(async () => {
    await app?.close();
  });

  const explain = (id: number | string) =>
    request(app.getHttpServer()).get(`${API}/queries/${id}/explain`);

  it('plans a SELECT the application ran, with its recorded parameters', async () => {
    const select = (await queriesOf(app)).find(
      (entry) =>
        entry.payload.query.startsWith('SELECT') && entry.payload.query.includes('"title" = ?'),
    );
    expect(select?.payload.parameters).toEqual(['a']);

    const response = await explain(select!.id!).expect(200);

    expect(response.body.data).toMatchObject({
      entryId: select!.id,
      database: 'sqlite',
      format: 'text',
      generic: false,
      truncated: false,
    });
    expect(response.body.data.plan).toMatch(/^QUERY PLAN\n`--SCAN book/i);
  });

  // The plan is NestLens's own statement. Recorded, it sat among the
  // application's queries, was tagged SLOW, fed alerting and N+1 detection.
  it('records none of its own statements as the application queries', async () => {
    const select = (await queriesOf(app)).find(
      (entry) =>
        entry.payload.query.startsWith('SELECT') && entry.payload.query.includes('"title" = ?'),
    );
    const before = (await queriesOf(app)).length;

    await explain(select!.id!).expect(200);
    await explain(select!.id!).expect(200);

    const after = await queriesOf(app);
    expect(after.length).toBe(before);
    expect(after.some((entry) => entry.payload.query.startsWith('EXPLAIN'))).toBe(false);
  });

  it('refuses an INSERT, and never sends it', async () => {
    const insert = (await queriesOf(app)).find((entry) => entry.payload.query.startsWith('INSERT'));

    const response = await explain(insert!.id!).expect(400);

    expect(response.body.error).toMatchObject({
      code: 'ERR_BAD_REQUEST',
      details: { reason: 'not-select' },
    });
  });

  it('refuses an entry that is not a query', async () => {
    const [requestEntry] = await app
      .get<StorageInterface>(STORAGE)
      .find({ type: 'request', limit: 1 });

    const response = await explain(requestEntry.id!).expect(400);

    expect(response.body.error.details).toEqual({ reason: 'not-a-query' });
  });

  // A GET changes nothing, but this one runs a statement on the
  // application's database: a page on another site could make a browser the
  // guard lets in ask for plans, as many as it likes.
  it.each([
    ['Sec-Fetch-Site: cross-site', { 'Sec-Fetch-Site': 'cross-site' }],
    ['Sec-Fetch-Site: same-site', { 'Sec-Fetch-Site': 'same-site' }],
    ['a foreign Origin', { Origin: 'https://evil.example' }],
  ])('refuses a request another site made: %s', async (_name, headers) => {
    const select = (await queriesOf(app)).find((entry) => entry.payload.query.startsWith('SELECT'));

    await explain(select!.id!).set(headers).expect(403);
  });

  it('answers the dashboard and a script', async () => {
    const select = (await queriesOf(app)).find((entry) => entry.payload.query.startsWith('SELECT'));

    await explain(select!.id!).set('Sec-Fetch-Site', 'same-origin').expect(200);
    await explain(select!.id!).expect(200);
  });

  it('answers 404 for an id nothing was recorded under, and 400 for one that is not a number', async () => {
    await explain(999_999).expect(404);
    await explain('1;DROP').expect(400);
  });
});

describe('who may ask for a plan', () => {
  vi.setConfig({ testTimeout: 30_000, hookTimeout: 30_000 });

  let app: INestApplication | undefined;

  afterEach(async () => {
    await app?.close();
    app = undefined;
    vi.unstubAllEnvs();
  });

  const firstSelect = async (application: INestApplication): Promise<number> => {
    await request(application.getHttpServer()).get('/library/find').expect(200);
    const select = (await queriesOf(application)).find((entry) =>
      entry.payload.query.startsWith('SELECT'),
    );
    return select!.id!;
  };

  it('nobody NestLensGuard turns away', async () => {
    app = await boot({
      watchers: { request: true, query: true },
      authorization: { canAccess: () => false },
    });
    const id = await firstSelect(app);

    await request(app.getHttpServer()).get(`${API}/queries/${id}/explain`).expect(403);
  });

  it('nobody in production, until production is one of its allowedEnvironments', async () => {
    vi.stubEnv('NODE_ENV', 'production');
    app = await boot({
      watchers: { request: true, query: { explain: true } },
      authorization: { allowedEnvironments: ['production'] },
    });
    const id = await firstSelect(app);

    const refused = await request(app.getHttpServer())
      .get(`${API}/queries/${id}/explain`)
      .expect(403);
    expect(refused.body.error.message).toContain(
      "Add 'production' to watchers.query.explain.allowedEnvironments",
    );
    await app.close();

    app = await boot({
      watchers: { request: true, query: { explain: { allowedEnvironments: ['production'] } } },
      authorization: { allowedEnvironments: ['production'] },
    });
    const unrecordedId = await firstSelect(app);

    // A plan of a statement with placeholders needs the values, and they are
    // not recorded in production until captureParameters says so.
    const missing = await request(app.getHttpServer())
      .get(`${API}/queries/${unrecordedId}/explain`)
      .expect(400);
    expect(missing.body.error.message).toContain('watchers.query.captureParameters');
    await app.close();

    app = await boot({
      watchers: {
        request: true,
        query: { explain: { allowedEnvironments: ['production'] }, captureParameters: true },
      },
      authorization: { allowedEnvironments: ['production'] },
    });
    const allowedId = await firstSelect(app);

    await request(app.getHttpServer()).get(`${API}/queries/${allowedId}/explain`).expect(200);
  });
});
