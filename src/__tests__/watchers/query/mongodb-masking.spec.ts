/**
 * What a MongoDB command's entry holds once it is stored, through the real
 * collector and masker.
 *
 * The command document is the application's data and goes in `parameters`, a
 * container, so a field in it is masked by name like a request body's. The
 * query text is NestLens's own field and holds no values. This runs without a
 * server; `mongodb-real.integration.spec.ts` repeats it against one.
 */
import { EventEmitter } from 'node:events';
import { Binary, Decimal128, Long, ObjectId, Timestamp, UUID } from 'mongodb';
import { describe, it, expect, afterEach } from 'vitest';
import { Test, TestingModule } from '@nestjs/testing';
import { NestLensModule } from '../../../nestlens.module';
import { CollectorService } from '../../../core/collector.service';
import { STORAGE } from '../../../core/storage';
import { QueryEntry } from '../../../types';
import { NestLensConfig } from '../../../nestlens.config';

class FakeMongoClient extends EventEmitter {
  readonly options = { monitorCommands: true };
  db(): unknown {
    return {};
  }
  startSession(): unknown {
    return {};
  }
}

let moduleRef: TestingModule | undefined;

afterEach(async () => {
  await moduleRef?.close();
  moduleRef = undefined;
});

const stored = async (
  security?: NestLensConfig['security'],
  documents: unknown[] = [{ email: 'ada@example.com', password: 'hunter2', apiKey: 'k-1' }],
): Promise<QueryEntry> => {
  const client = new FakeMongoClient();
  moduleRef = await Test.createTestingModule({
    imports: [NestLensModule.forRoot({ watchers: { query: true }, security })],
    providers: [{ provide: 'MONGO', useValue: client }],
  }).compile();
  moduleRef.useLogger(false);
  await moduleRef.init();

  client.emit('commandStarted', {
    commandName: 'insert',
    databaseName: 'app',
    requestId: 1,
    command: {
      insert: 'users',
      documents,
      $db: 'app',
    },
  });
  client.emit('commandSucceeded', { commandName: 'insert', requestId: 1, duration: 2 });

  await moduleRef.get(CollectorService).flush();
  const storage = moduleRef.get(STORAGE) as unknown as {
    find: (filter: { type: string }) => Promise<QueryEntry[]>;
  };
  const [entry] = await storage.find({ type: 'query' });
  if (!entry) throw new Error('no query entry was stored');
  return entry;
};

describe('a stored MongoDB command', () => {
  it('has the credentials in its documents masked by name, and the rest kept', async () => {
    const entry = await stored();

    expect(entry.payload.query).toBe('users.insert(1 document)');
    expect(entry.payload.parameters).toEqual([
      {
        insert: 'users',
        documents: [
          { email: 'ada@example.com', password: '***REDACTED***', apiKey: '***REDACTED***' },
        ],
      },
    ]);
  });

  // Masking walks an object's own fields, so an ObjectId was stored as
  // `{ buffer: '[Buffer 12 bytes]' }` and a Long as `{ low, high, unsigned }`.
  it('has BSON values written as the shell writes them, and binary data as its size', async () => {
    const entry = await stored(undefined, [
      {
        _id: new ObjectId('6b0c35caaf4fb7d48912d137'),
        count: Long.fromNumber(5),
        price: Decimal128.fromString('1.50'),
        at: new Timestamp({ t: 1, i: 2 }),
        file: new Binary(Buffer.alloc(2048)),
        uuid: new UUID('6b0c35ca-af4f-4b7d-8912-d137aaaaaaaa'),
        createdAt: new Date(0),
      },
    ]);

    expect(
      (entry.payload.parameters?.[0] as { documents: Record<string, unknown>[] }).documents[0],
    ).toEqual({
      _id: 'new ObjectId("6b0c35caaf4fb7d48912d137")',
      count: 'new Long("5")',
      price: 'new Decimal128("1.50")',
      at: 'new Timestamp({ t: 1, i: 2 })',
      file: 'Binary(2048 bytes)',
      uuid: 'new UUID("6b0c35ca-af4f-4b7d-8912-d137aaaaaaaa")',
      createdAt: '1970-01-01T00:00:00.000Z',
    });
  });

  it('has a field the application named masked as well', async () => {
    const entry = await stored({ dataMasking: { sensitiveParams: ['email'] } });

    expect(
      (entry.payload.parameters?.[0] as { documents: Record<string, unknown>[] }).documents[0]
        ?.email,
    ).toBe('***REDACTED***');
  });
});
