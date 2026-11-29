/**
 * MongoDB commands, recorded from the driver's command monitoring.
 *
 * Mongoose and the native driver both run every operation through one
 * `MongoClient`, which emits `commandStarted`, `commandSucceeded` (with its
 * `duration`) and `commandFailed` when it was created with
 * `monitorCommands: true`. The client below is shaped like the driver's
 * (6.22 and 7.9, measured): an EventEmitter with `options.monitorCommands`,
 * events keyed by `requestId`, the command document on the started event only.
 */
import { EventEmitter } from 'node:events';
import { describe, it, expect, vi, afterEach } from 'vitest';
import { DiscoveryService } from '@nestjs/core';
import { Logger } from '@nestjs/common';
import { Test } from '@nestjs/testing';
import { CollectorService } from '../../../core/collector.service';
import { runInRequestContext } from '../../../core/request-context';
import { NESTLENS_CONFIG, NestLensConfig } from '../../../nestlens.config';
import { QueryWatcher } from '../../../watchers/query/query.watcher';
import { NESTLENS_MONGO_CLIENT } from '../../../watchers/query/mongodb';

interface Recorded {
  payload: {
    query: string;
    parameters?: unknown[];
    duration: number;
    slow: boolean;
    source?: string;
    connection?: string;
    error?: string;
  };
  requestId?: string;
}

class FakeMongoClient extends EventEmitter {
  private nextRequestId = 1;

  constructor(
    readonly options: {
      monitorCommands: boolean;
      metadata?: { driver: { name: string; version: string } };
    } = { monitorCommands: true },
  ) {
    super();
  }

  db(): unknown {
    return {};
  }

  startSession(): unknown {
    return {};
  }

  /** What the driver emits before sending a command; returns its request id. */
  start(command: Record<string, unknown>, databaseName = 'app'): number {
    const requestId = this.nextRequestId++;
    this.emit('commandStarted', {
      commandName: Object.keys(command)[0],
      databaseName,
      requestId,
      command,
    });
    return requestId;
  }

  succeed(requestId: number, commandName: string, duration = 3, reply: unknown = { ok: 1 }): void {
    this.emit('commandSucceeded', { commandName, requestId, duration, reply });
  }

  fail(requestId: number, commandName: string, failure: unknown, duration = 2): void {
    this.emit('commandFailed', { commandName, requestId, duration, failure });
  }

  /** A command that started and succeeded. */
  run(command: Record<string, unknown>, duration = 3, reply?: unknown): void {
    const requestId = this.start(command);
    this.succeed(requestId, Object.keys(command)[0] as string, duration, reply);
  }
}

/** A Mongoose connection, as `@nestjs/mongoose` provides it: `getClient()` and `model()`. */
const mongooseConnection = (client: FakeMongoClient | undefined): object => ({
  getClient: () => client,
  model: () => undefined,
  collection: () => undefined,
});

const build = async (
  providers: unknown[],
  options: { tokens?: (string | symbol)[]; config?: NestLensConfig } = {},
) => {
  const recorded: Recorded[] = [];

  const collector = {
    collect: async (_type: string, payload: Recorded['payload'], requestId?: string) =>
      void recorded.push({ payload, requestId }),
    collectImmediate: async () => null,
  } as unknown as CollectorService;

  const moduleRef = await Test.createTestingModule({
    providers: [
      QueryWatcher,
      { provide: CollectorService, useValue: collector },
      {
        provide: NESTLENS_CONFIG,
        useValue: options.config ?? ({ watchers: { query: true } } as NestLensConfig),
      },
      {
        provide: DiscoveryService,
        useValue: {
          getProviders: () =>
            providers.map((instance, index) => ({ instance, token: options.tokens?.[index] })),
        },
      },
    ],
  }).compile();

  const watcher = moduleRef.get(QueryWatcher);
  watcher.onApplicationBootstrap();

  return { watcher, recorded };
};

afterEach(() => {
  vi.restoreAllMocks();
});

describe('a MongoClient with monitorCommands', () => {
  it('records a find as its collection, command and filter, with the duration the driver measured', async () => {
    const client = new FakeMongoClient();
    const { recorded } = await build([client]);

    client.run(
      {
        find: 'users',
        filter: { email: 'ada@example.com', age: { $gt: 30 } },
        limit: 1,
        lsid: { id: 'session' },
        $clusterTime: { clusterTime: 1, signature: { hash: 'h', keyId: 1 } },
        $db: 'app',
      },
      7,
    );

    expect(recorded).toEqual([
      {
        payload: {
          query: 'users.find({ email: ?, age: { $gt: ? } })',
          parameters: [
            { find: 'users', filter: { email: 'ada@example.com', age: { $gt: 30 } }, limit: 1 },
          ],
          duration: 7,
          slow: false,
          source: 'mongodb',
          connection: 'app',
        },
        requestId: undefined,
      },
    ]);
  });

  it('keeps every value out of the query text, so the text never holds application data', async () => {
    const client = new FakeMongoClient();
    const { recorded } = await build([client]);

    client.run({
      update: 'users',
      updates: [{ q: { _id: 'id-1' }, u: { $set: { password: 'hunter2' } } }],
    });
    client.run({
      aggregate: 'orders',
      pipeline: [
        { $match: { status: 'paid', tags: ['a', 'b'] } },
        { $group: { _id: '$customer' } },
      ],
      cursor: {},
    });
    client.run({ insert: 'users', documents: [{ password: 'hunter2' }, { password: 'x' }] });
    client.run({ delete: 'sessions', deletes: [{ q: { token: 't-1' }, limit: 1 }] });

    expect(recorded.map((entry) => entry.payload.query)).toEqual([
      'users.update({ _id: ? }, { $set: { password: ? } })',
      'orders.aggregate([{ $match: { status: ?, tags: [?] } }, { $group: { _id: ? } }])',
      'users.insert(2 documents)',
      'sessions.delete({ token: ? })',
    ]);
    expect(recorded.map((entry) => entry.payload.query).join('\n')).not.toMatch(
      /hunter2|id-1|paid|t-1|customer/,
    );
  });

  it('records a command with no collection by its name', async () => {
    const client = new FakeMongoClient();
    const { recorded } = await build([client]);

    client.run({ dropDatabase: 1 });
    client.run({ getMore: 42, collection: 'users', batchSize: 1 });
    client.run({ createIndexes: 'users', indexes: [{ key: { email: 1 }, name: 'email_1' }] });
    // A string that names a user, not a collection.
    client.run({ dropUser: 'ada' });

    expect(recorded.map((entry) => entry.payload.query)).toEqual([
      'dropDatabase',
      'users.getMore',
      'users.createIndexes',
      'dropUser',
    ]);
  });

  it.each([
    ['saslStart', { saslStart: 1, mechanism: 'SCRAM-SHA-256', payload: 'n,,n=app,r=nonce' }],
    ['saslContinue', { saslContinue: 1, conversationId: 1, payload: 'c=biws,p=proof' }],
    ['authenticate', { authenticate: 1, user: 'app', mechanism: 'MONGODB-X509' }],
    ['getnonce', { getnonce: 1 }],
    ['createUser', { createUser: 'app', pwd: 'hunter2', roles: [] }],
    ['updateUser', { updateUser: 'app', pwd: 'hunter2' }],
    ['copydbsaslstart', { copydbsaslstart: 1, payload: 'secret' }],
    ['copydbgetnonce', { copydbgetnonce: 1 }],
    ['copydb', { copydb: 1, fromdb: 'a', todb: 'b', username: 'u', key: 'k' }],
    ['logout', { logout: 1 }],
    ['hello', { hello: 1, speculativeAuthenticate: { saslStart: 1, payload: 'secret' } }],
    ['isMaster', { isMaster: 1, speculativeAuthenticate: { saslStart: 1, payload: 'secret' } }],
    ['ismaster', { ismaster: 1 }],
  ])('never records %s, which can carry credentials', async (name, command) => {
    const client = new FakeMongoClient();
    const { recorded } = await build([client]);

    const requestId = client.start(command);
    client.succeed(requestId, name);
    const failedId = client.start(command);
    client.fail(failedId, name, new Error('Authentication failed.'));

    expect(recorded).toEqual([]);
  });

  it.each([
    ['ping', { ping: 1 }],
    ['endSessions', { endSessions: [{ id: 'session' }] }],
    ['killCursors', { killCursors: 'users', cursors: [42] }],
  ])('leaves out %s, which the driver sends on its own', async (_name, command) => {
    const client = new FakeMongoClient();
    const { recorded } = await build([client]);

    client.run(command);

    expect(recorded).toEqual([]);
  });

  it('records a failed command with its code name, code and first line', async () => {
    const client = new FakeMongoClient();
    const { recorded } = await build([client]);

    const requestId = client.start({ nope: 1 });
    client.fail(
      requestId,
      'nope',
      Object.assign(new Error("no such command: 'nope'\nsecond line"), {
        code: 59,
        codeName: 'CommandNotFound',
      }),
      4,
    );

    expect(recorded).toEqual([
      expect.objectContaining({
        payload: expect.objectContaining({
          query: 'nope',
          duration: 4,
          source: 'mongodb',
          error: "CommandNotFound (59): no such command: 'nope'",
        }),
      }),
    ]);
  });

  it('cuts a long error at 500 code points', async () => {
    const client = new FakeMongoClient();
    const { recorded } = await build([client]);

    const requestId = client.start({ find: 'users', filter: {} });
    client.fail(requestId, 'find', new Error('😀'.repeat(600)));

    const error = recorded[0]?.payload.error ?? '';
    expect(Array.from(error.replace('… (truncated)', ''))).toHaveLength(500);
    expect(error.endsWith('… (truncated)')).toBe(true);
  });

  // An insert that hits a unique index succeeds as a command — the reply has
  // `ok: 1` and `writeErrors` — while the driver throws to the application
  // (measured on 6.22 and 7.9: E11000 arrives on `commandSucceeded`).
  it('records a write that the server refused as a failure', async () => {
    const client = new FakeMongoClient();
    const { recorded } = await build([client]);

    client.run({ insert: 'users', documents: [{ email: 'a@b.c' }] }, 2, {
      n: 0,
      writeErrors: [
        { index: 0, code: 11000, errmsg: 'E11000 duplicate key error collection: app.users' },
      ],
      ok: 1,
    });
    client.run({ update: 'users', updates: [{ q: {}, u: {} }] }, 2, {
      n: 1,
      writeConcernError: { code: 64, codeName: 'WriteConcernFailed', errmsg: 'waiting timed out' },
      ok: 1,
    });

    expect(recorded.map((entry) => entry.payload.error)).toEqual([
      '11000: E11000 duplicate key error collection: app.users',
      'WriteConcernFailed (64): waiting timed out',
    ]);
  });

  it('marks a command slower than the threshold as slow', async () => {
    const client = new FakeMongoClient();
    const { recorded } = await build([client], {
      config: { watchers: { query: { slowThreshold: 10 } } } as NestLensConfig,
    });

    client.run({ find: 'users', filter: {} }, 11);

    expect(recorded[0]?.payload.slow).toBe(true);
  });

  it('honours ignorePatterns against the query text', async () => {
    const client = new FakeMongoClient();
    const { recorded } = await build([client], {
      config: { watchers: { query: { ignorePatterns: [/^audit\./] } } } as NestLensConfig,
    });

    client.run({ find: 'audit', filter: {} });
    client.run({ find: 'users', filter: {} });

    expect(recorded.map((entry) => entry.payload.query)).toEqual(['users.find({})']);
  });

  // The started event comes before the driver serialises the command, which
  // is where a cycle is refused.
  it('records a document that refers to itself, cut where the cycle closes', async () => {
    const client = new FakeMongoClient();
    const { recorded } = await build([client]);
    const filter: Record<string, unknown> = { a: 1 };
    filter.self = filter;

    client.run({ find: 'users', filter });

    expect(recorded[0]?.payload.parameters).toEqual([
      { find: 'users', filter: { a: 1, self: '[Circular]' } },
    ]);
    expect(recorded[0]?.payload.query).toContain('users.find({ a: ?, self: { a: ?, self:');
  });

  it('records nothing for a reply it never saw start', async () => {
    const client = new FakeMongoClient();
    const { recorded } = await build([client]);

    client.succeed(99, 'find');

    expect(recorded).toEqual([]);
  });

  /**
   * Bounded by count alone, ten thousand commands whose replies never came,
   * each holding up to 64 KB of rendered document, could keep 0.6 GB. The
   * waiting documents are bounded by their size too: past it the oldest is
   * forgotten, as it is past the count.
   */
  it('forgets the oldest waiting command once the waiting documents pass their size bound', async () => {
    const client = new FakeMongoClient();
    const { recorded } = await build([client]);
    const large = { insert: 'logs', documents: [{ text: 'x'.repeat(60 * 1024) }] };

    const oldest = client.start(large);
    let latest = oldest;
    // 16 MB of 60 KB documents, and some over.
    for (let index = 0; index < 300; index++) latest = client.start(large);
    client.succeed(oldest, 'insert');
    client.succeed(latest, 'insert');

    expect(recorded).toHaveLength(1);
    expect(recorded[0]?.payload.query).toBe('logs.insert(1 document)');
  });

  it('keeps every small command waiting within the size bound', async () => {
    const client = new FakeMongoClient();
    const { recorded } = await build([client]);

    const ids = Array.from({ length: 500 }, (_, index) =>
      client.start({ find: 'users', filter: { n: index } }),
    );
    for (const id of ids) client.succeed(id, 'find');

    expect(recorded).toHaveLength(500);
  });
});

describe('which request a command belongs to', () => {
  it('is the request it started in, even when the reply arrives outside it', async () => {
    const client = new FakeMongoClient();
    const { recorded } = await build([client]);

    const requestId = runInRequestContext('request-1', () => client.start({ find: 'users' }));
    runInRequestContext('request-2', () => client.succeed(requestId, 'find'));

    expect(recorded.map((entry) => entry.requestId)).toEqual(['request-1']);
  });

  it('is none for a command started outside a request, whatever context the reply arrives in', async () => {
    const client = new FakeMongoClient();
    const recorded: Recorded[] = [];
    const contexts: (string | undefined)[] = [];
    const { currentRequestId } = await import('../../../core/request-context');
    const { watcher } = await build([client]);
    // The collector falls back to the ambient context when it is given no
    // request id, so what matters is the context `collect` runs in.
    vi.spyOn(
      (watcher as unknown as { collector: CollectorService }).collector,
      'collect',
    ).mockImplementation(async (_type, payload, requestId) => {
      contexts.push(currentRequestId());
      recorded.push({ payload: payload as Recorded['payload'], requestId });
    });

    const requestId = client.start({ find: 'users' });
    runInRequestContext('request-2', () => client.succeed(requestId, 'find'));

    expect(recorded.map((entry) => entry.requestId)).toEqual([undefined]);
    expect(contexts).toEqual([undefined]);
  });

  // Drivers 4 and 5 hand a command to a pooled connection from whichever
  // operation's callback is running: measured on 4.17.2 and 5.9.2, 397 of 400
  // concurrent finds saw another request's context on `commandStarted`, and on
  // 6.22.0 and 7.9.1 none did. A wrong request is worse than none.
  it.each(['4.17.2', '5.9.2'])(
    'is none on driver %s, whose events run in another operation’s context',
    async (version) => {
      const client = new FakeMongoClient({
        monitorCommands: true,
        metadata: { driver: { name: 'nodejs', version } },
      });
      const contexts: (string | undefined)[] = [];
      const recorded: Recorded[] = [];
      const { currentRequestId } = await import('../../../core/request-context');
      const { watcher } = await build([client]);
      vi.spyOn(
        (watcher as unknown as { collector: CollectorService }).collector,
        'collect',
      ).mockImplementation(async (_type, payload, requestId) => {
        contexts.push(currentRequestId());
        recorded.push({ payload: payload as Recorded['payload'], requestId });
      });

      runInRequestContext('request-1', () => {
        const requestId = client.start({ find: 'users' });
        client.succeed(requestId, 'find');
      });

      expect(recorded).toHaveLength(1);
      expect(recorded[0]?.requestId).toBeUndefined();
      expect(contexts).toEqual([undefined]);
    },
  );

  it('is kept on driver 6', async () => {
    const client = new FakeMongoClient({
      monitorCommands: true,
      metadata: { driver: { name: 'nodejs', version: '6.22.0' } },
    });
    const { recorded } = await build([client]);

    runInRequestContext('request-1', () => client.run({ find: 'users' }));

    expect(recorded.map((entry) => entry.requestId)).toEqual(['request-1']);
  });
});

describe('finding MongoDB clients', () => {
  it('finds the client of a Mongoose connection, as @nestjs/mongoose provides it', async () => {
    const client = new FakeMongoClient();
    const { recorded, watcher } = await build([mongooseConnection(client)]);

    client.run({ find: 'users', filter: {} });

    expect(recorded).toHaveLength(1);
    expect(watcher.watcherStatus()).toEqual(
      expect.objectContaining({
        state: 'recording',
        reason: 'Recording the queries of 1 MongoDB client.',
      }),
    );
  });

  it('records a client once, however many connections and providers share it', async () => {
    const client = new FakeMongoClient();
    const { recorded, watcher } = await build([
      client,
      mongooseConnection(client),
      mongooseConnection(client),
    ]);

    client.run({ find: 'users', filter: {} });

    expect(recorded).toHaveLength(1);
    expect(client.listenerCount('commandStarted')).toBe(1);
    expect(watcher.watcherStatus().reason).toBe('Recording the queries of 1 MongoDB client.');
  });

  it('leaves alone a provider that only looks a little like a client', async () => {
    const { watcher } = await build([
      { on: () => undefined, db: () => undefined },
      { getClient: () => ({}) },
      { getClient: () => ({ on: () => undefined }), model: () => undefined, collection: () => 1 },
    ]);

    expect(watcher.watcherStatus().reason).toBe(
      "No TypeORM DataSource, Prisma client or MongoDB client was found among the application's providers.",
    );
  });

  it('says what is missing when no client is found', async () => {
    const { watcher } = await build([]);

    expect(watcher.watcherStatus()).toEqual(
      expect.objectContaining({
        state: 'waiting',
        reason:
          "No TypeORM DataSource, Prisma client or MongoDB client was found among the application's providers.",
      }),
    );
  });

  it('says what to pass when a client was created without monitorCommands, and listens to nothing', async () => {
    const client = new FakeMongoClient({ monitorCommands: false });
    const warn = vi.spyOn(Logger.prototype, 'warn').mockImplementation(() => undefined);
    const { watcher } = await build([mongooseConnection(client)]);

    expect(client.listenerCount('commandStarted')).toBe(0);
    const status = watcher.watcherStatus();
    expect(status.state).toBe('waiting');
    expect(status.reason).toContain('1 MongoDB client(s) were created without monitorCommands');
    expect(status.reason).toContain('MongooseModule.forRoot(uri, { monitorCommands: true })');
    expect(status.reason).toContain('new MongoClient(uri, { monitorCommands: true })');
    expect(status.docs).toContain('integrations/mongodb#monitorcommands');
    expect(warn).toHaveBeenCalledWith(expect.stringContaining('monitorCommands: true'));
  });

  it('says so beside what it records when one client is monitored and another is not', async () => {
    vi.spyOn(Logger.prototype, 'warn').mockImplementation(() => undefined);
    const { watcher } = await build([
      new FakeMongoClient(),
      new FakeMongoClient({ monitorCommands: false }),
    ]);

    const status = watcher.watcherStatus();
    expect(status.state).toBe('recording');
    expect(status.reason).toContain('Recording the queries of 1 MongoDB client.');
    expect(status.reason).toContain('1 MongoDB client(s) were created without monitorCommands');
  });

  it('says that a Mongoose connection had no client yet at bootstrap', async () => {
    vi.spyOn(Logger.prototype, 'warn').mockImplementation(() => undefined);
    const unopened = await build([mongooseConnection(undefined)], {
      tokens: [NESTLENS_MONGO_CLIENT],
    });

    expect(unopened.watcher.watcherStatus()).toEqual(
      expect.objectContaining({
        state: 'waiting',
        reason: expect.stringContaining('had not been opened'),
      }),
    );
  });

  it('says a client it could not listen to, and still records the others', async () => {
    vi.spyOn(Logger.prototype, 'warn').mockImplementation(() => undefined);
    const refusing = new FakeMongoClient();
    refusing.on = () => {
      throw new Error('listeners are frozen');
    };
    const { watcher } = await build([refusing]);

    expect(watcher.watcherStatus()).toEqual(
      expect.objectContaining({
        state: 'waiting',
        reason: expect.stringContaining('could not attach to them: listeners are frozen'),
      }),
    );

    const client = new FakeMongoClient();
    const both = await build([refusing, client]);
    client.run({ find: 'users' });
    expect(both.recorded).toHaveLength(1);
  });

  it('warns about a value under NESTLENS_MONGO_CLIENT that is not a client or a connection', async () => {
    const warn = vi.spyOn(Logger.prototype, 'warn').mockImplementation(() => undefined);

    await build([{ not: 'a client' }], { tokens: [NESTLENS_MONGO_CLIENT] });

    expect(warn).toHaveBeenCalledWith(
      expect.stringContaining(
        'NESTLENS_MONGO_CLIENT is neither a MongoClient nor a Mongoose connection',
      ),
    );
  });

  it('attaches nothing when the watcher is off', async () => {
    const client = new FakeMongoClient();
    const { watcher } = await build([client], {
      config: { watchers: { query: false } } as NestLensConfig,
    });

    expect(client.listenerCount('commandStarted')).toBe(0);
    expect(watcher.watcherStatus().state).toBe('off');
  });
});

describe('closing', () => {
  it('takes its listeners off the client', async () => {
    const client = new FakeMongoClient();
    const { watcher, recorded } = await build([client]);

    watcher.onModuleDestroy();
    client.run({ find: 'users' });

    expect(recorded).toEqual([]);
    for (const event of ['commandStarted', 'commandSucceeded', 'commandFailed']) {
      expect(client.listenerCount(event)).toBe(0);
    }
  });

  it('hands a client to the next application waiting for it', async () => {
    const client = new FakeMongoClient();
    const first = await build([client]);
    const second = await build([client]);

    expect(second.watcher.watcherStatus()).toEqual(
      expect.objectContaining({
        state: 'waiting',
        reason: expect.stringContaining("recorded by another application's NestLens"),
      }),
    );
    client.run({ find: 'users' });
    expect(first.recorded).toHaveLength(1);
    expect(second.recorded).toHaveLength(0);

    first.watcher.onModuleDestroy();
    client.run({ find: 'users' });

    expect(first.recorded).toHaveLength(1);
    expect(second.recorded).toHaveLength(1);
    expect(client.listenerCount('commandStarted')).toBe(1);
    expect(second.watcher.watcherStatus().state).toBe('recording');

    second.watcher.onModuleDestroy();
    expect(client.listenerCount('commandStarted')).toBe(0);
    const third = await build([client]);
    expect(third.watcher.watcherStatus().state).toBe('recording');
  });

  it('forgets a command still in flight when it closes', async () => {
    const client = new FakeMongoClient();
    const first = await build([client]);
    const requestId = client.start({ find: 'users' });

    first.watcher.onModuleDestroy();
    const second = await build([client]);
    client.succeed(requestId, 'find');

    expect(first.recorded).toEqual([]);
    expect(second.recorded).toEqual([]);
  });
});
