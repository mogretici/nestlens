/**
 * MongoDB commands against a real server, through Mongoose and the native
 * driver, in a real Nest application answering HTTP.
 *
 * Skipped unless `MONGODB_URL` is set (CI runs a MongoDB service):
 *
 *     MONGODB_URL=mongodb://127.0.0.1:27017 npm test
 *
 * Each run works in a database of its own and drops it afterwards. Mongoose 9
 * brings driver 7 and the native client here is driver 6, so both majors that
 * keep the request context are exercised. The Mongoose connection is provided
 * the way `@nestjs/mongoose` provides one: `createConnection(uri, options)`
 * under `getConnectionToken()`, which is `'DatabaseConnection'`.
 */
import { describe, it, expect, beforeAll, afterAll } from 'vitest';
import { Controller, Get, Inject, INestApplication, Module, Param } from '@nestjs/common';
import { NestFactory } from '@nestjs/core';
import { Test } from '@nestjs/testing';
import { ExpressAdapter } from '@nestjs/platform-express';
import request from 'supertest';
import mongoose, { Connection, Model, Schema } from 'mongoose';
import { MongoClient } from 'mongodb';
import { NestLensModule } from '../../../nestlens.module';
import { CollectorService } from '../../../core/collector.service';
import { STORAGE } from '../../../core/storage';
import { QueryWatcher } from '../../../watchers/query/query.watcher';
import { REQUEST_ID_HEADER } from '../../../watchers/request.watcher';
import { NESTLENS_MONGO_CLIENT } from '../../../watchers/query/mongodb';
import { QueryEntry } from '../../../types';

const MONGODB_URL = process.env.MONGODB_URL;
const DATABASE = `nestlens_mongodb_test_${process.pid}_${Date.now()}`;
const PASSWORD = 'hunter2-never-stored';
const USER_PASSWORD = 'pwd-never-stored';

interface User {
  email: string;
  password: string;
}

const CONNECTION = 'DatabaseConnection';
const NATIVE = 'NATIVE_MONGO_CLIENT';

@Controller()
class UsersController {
  private readonly users: Model<User>;

  constructor(
    @Inject(CONNECTION) private readonly connection: Connection,
    @Inject(NATIVE) private readonly native: MongoClient,
  ) {
    this.users =
      connection.models.User ??
      connection.model<User>(
        'User',
        new Schema<User>({ email: { type: String, unique: true }, password: String }),
      );
  }

  @Get('signup/:email')
  async signup(@Param('email') email: string): Promise<{ ok: boolean }> {
    await this.users.create({ email, password: PASSWORD });
    return { ok: true };
  }

  @Get('duplicate/:email')
  async duplicate(@Param('email') email: string): Promise<{ ok: boolean }> {
    try {
      await this.users.create({ email, password: PASSWORD });
      return { ok: true };
    } catch {
      return { ok: false };
    }
  }

  @Get('users/:email')
  async find(@Param('email') email: string): Promise<{ found: boolean }> {
    return { found: (await this.users.findOne({ email }).lean()) !== null };
  }

  @Get('native/:email')
  async findNative(@Param('email') email: string): Promise<{ found: boolean }> {
    const user = await this.native.db(DATABASE).collection('users').findOne({ email });
    return { found: user !== null };
  }

  @Get('create-user')
  async createUser(): Promise<{ ok: boolean }> {
    await this.native
      .db(DATABASE)
      .command({ createUser: `u${process.pid}`, pwd: USER_PASSWORD, roles: [] });
    await this.native.db(DATABASE).command({ dropUser: `u${process.pid}` });
    return { ok: true };
  }
}

@Module({
  imports: [NestLensModule.forRoot({ watchers: { request: true, query: true } })],
  controllers: [UsersController],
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
class AppModule {}

describe.skipIf(!MONGODB_URL)('MongoDB commands on a real server', () => {
  let app: INestApplication;
  let server: ReturnType<INestApplication['getHttpServer']>;

  const queries = async (): Promise<QueryEntry[]> => {
    await app.get(CollectorService).flush();
    const storage = app.get(STORAGE) as unknown as {
      find: (filter: { type: string; limit?: number }) => Promise<QueryEntry[]>;
    };
    return (await storage.find({ type: 'query', limit: 1000 })).filter(
      (entry) => entry.payload.source === 'mongodb',
    );
  };

  beforeAll(async () => {
    app = await NestFactory.create(AppModule, new ExpressAdapter(), { logger: false });
    await app.listen(0, '127.0.0.1');
    server = app.getHttpServer();
    await app.get<Connection>(CONNECTION).model('User').init();
  });

  afterAll(async () => {
    if (!app) return;
    await app.get<Connection>(CONNECTION).dropDatabase();
    await app.get<Connection>(CONNECTION).close();
    await app.get<MongoClient>(NATIVE).close();
    await app.close();
  });

  it('is recording both clients', () => {
    expect(app.get(QueryWatcher).watcherStatus()).toEqual(
      expect.objectContaining({
        state: 'recording',
        reason: 'Recording the queries of 2 MongoDB clients.',
      }),
    );
  });

  it('records a Mongoose find on the request that ran it, with the driver’s duration', async () => {
    await request(server).get('/signup/ada@example.com').expect(200);
    const response = await request(server).get('/users/ada@example.com').expect(200);

    const find = (await queries()).find(
      (entry) => entry.requestId === response.headers[REQUEST_ID_HEADER],
    );
    expect(find?.payload).toEqual(
      expect.objectContaining({
        query: 'users.find({ email: ? })',
        source: 'mongodb',
        connection: DATABASE,
        slow: false,
      }),
    );
    expect(typeof find?.payload.duration).toBe('number');
    expect(find?.payload.parameters?.[0]).toEqual(
      expect.objectContaining({ find: 'users', filter: { email: 'ada@example.com' } }),
    );
    expect(JSON.stringify(find?.payload.parameters)).not.toMatch(/lsid|\$clusterTime|signature/);
  });

  it('records a native driver find the same way', async () => {
    const response = await request(server).get('/native/ada@example.com').expect(200);

    const entries = (await queries()).filter(
      (entry) => entry.requestId === response.headers[REQUEST_ID_HEADER],
    );
    expect(entries.map((entry) => entry.payload.query)).toEqual(['users.find({ email: ? })']);
  });

  it('masks a password in the document it inserted, by its field name', async () => {
    const response = await request(server).get('/signup/grace@example.com').expect(200);

    const insert = (await queries()).find(
      (entry) =>
        entry.requestId === response.headers[REQUEST_ID_HEADER] &&
        entry.payload.query === 'users.insert(1 document)',
    );
    const document = (insert?.payload.parameters?.[0] as { documents: Record<string, unknown>[] })
      .documents[0];
    expect(document?.email).toBe('grace@example.com');
    expect(document?._id).toMatch(/^new ObjectId\("[0-9a-f]{24}"\)$/);
    expect(document?.password).toBe('***REDACTED***');
    expect(JSON.stringify(await queries())).not.toContain(PASSWORD);
  });

  it('records an insert the unique index refused as a failure', async () => {
    const response = await request(server).get('/duplicate/ada@example.com').expect(200);
    expect(response.body).toEqual({ ok: false });

    const insert = (await queries()).find(
      (entry) => entry.requestId === response.headers[REQUEST_ID_HEADER],
    );
    expect(insert?.payload.error).toMatch(/^11000: E11000 duplicate key error/);
  });

  it('never records a command that carries a password', async () => {
    const response = await request(server).get('/create-user').expect(200);

    const entries = (await queries()).filter(
      (entry) => entry.requestId === response.headers[REQUEST_ID_HEADER],
    );
    expect(entries.map((entry) => entry.payload.query)).toEqual(['dropUser']);
    expect(JSON.stringify(await queries())).not.toContain(USER_PASSWORD);
  });

  it('ties each of many concurrent commands to its own request', async () => {
    const emails = Array.from({ length: 40 }, (_, i) => `concurrent-${i}@example.com`);
    const responses = await Promise.all(
      emails.map((email, i) =>
        request(server).get(`/${i % 2 === 0 ? 'users' : 'native'}/${email}`),
      ),
    );
    const requestOf = new Map(
      responses.map((response, i) => [response.headers[REQUEST_ID_HEADER] as string, emails[i]]),
    );

    const finds = (await queries()).filter((entry) => requestOf.has(entry.requestId ?? ''));
    expect(finds).toHaveLength(emails.length);
    for (const entry of finds) {
      const filter = (entry.payload.parameters?.[0] as { filter: { email: string } }).filter;
      expect(filter.email).toBe(requestOf.get(entry.requestId as string));
    }
  });
});

describe.skipIf(!MONGODB_URL)('a real client created without monitorCommands', () => {
  it('is reported as waiting, with the option to pass', async () => {
    const client = await new MongoClient(MONGODB_URL as string).connect();
    try {
      const moduleRef = await Test.createTestingModule({
        imports: [NestLensModule.forRoot({ watchers: { query: true } })],
        providers: [{ provide: NESTLENS_MONGO_CLIENT, useValue: client }],
      }).compile();
      moduleRef.useLogger(false);
      await moduleRef.init();

      expect(moduleRef.get(QueryWatcher).watcherStatus()).toEqual(
        expect.objectContaining({
          state: 'waiting',
          reason: expect.stringContaining('created without monitorCommands'),
        }),
      );
      await moduleRef.close();
    } finally {
      await client.close();
    }
  });
});
