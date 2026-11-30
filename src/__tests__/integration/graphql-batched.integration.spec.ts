/**
 * Batched GraphQL on Mercurius: several operations in one HTTP request.
 *
 * Mercurius runs each operation of a batch with a context of its own, made
 * from the request's by `Object.create`, so one operation's tracking cannot
 * overwrite another's; the operations share the HTTP request, and so its id.
 * Measured: an entry per operation with its own name, errors, resolver count
 * and N+1 warnings, all under one request id — and a failures webhook paging
 * once for the request, as it does for one operation two of whose fields
 * failed.
 */
import { expect, it, beforeAll, afterAll, beforeEach, afterEach, vi } from 'vitest';
import { Module } from '@nestjs/common';
import { NestFactory } from '@nestjs/core';
import { FastifyAdapter, NestFastifyApplication } from '@nestjs/platform-fastify';
import { GraphQLModule } from '@nestjs/graphql';
import { MercuriusDriver, MercuriusDriverConfig } from '@nestjs/mercurius';
import { createServer, IncomingMessage, Server, ServerResponse } from 'http';
import { AddressInfo } from 'net';
import { CollectorService } from '../../core/collector.service';
import { NestLensModule } from '../../nestlens.module';
import { STORAGE, StorageInterface } from '../../core/storage/storage.interface';
import { GraphQLPayload } from '../../types';
import { describeMercurius } from '../support/mercurius-pairing';

const SCHEMA = `
  type Product { name: String! }
  type Item { id: ID!, product: Product! }
  type Order { id: ID!, items: [Item!]! }
  type Query {
    hello: String!
    orders: [Order!]!
    boom: String
    bang: String
  }
`;

const RESOLVERS = {
  Query: {
    hello: () => 'hello',
    boom: () => {
      throw new Error('alerting probe: boom failed');
    },
    bang: () => {
      throw new Error('alerting probe: bang failed');
    },
    orders: () =>
      Array.from({ length: 5 }, (_unused, index) => ({
        id: String(index),
        items: Array.from({ length: 4 }, (_i, j) => ({
          id: `${index}-${j}`,
          product: { name: `p${j}` },
        })),
      })),
  },
};

describeMercurius('batched GraphQL operations on Mercurius', () => {
  vi.setConfig({ testTimeout: 60_000, hookTimeout: 60_000 });

  let stub: Server;
  let posts: string[];
  let app: NestFastifyApplication;
  let storage: StorageInterface;

  beforeAll(async () => {
    stub = createServer((incoming: IncomingMessage, response: ServerResponse) => {
      const chunks: Buffer[] = [];
      incoming.on('data', (chunk: Buffer) => chunks.push(chunk));
      incoming.on('end', () => {
        posts.push((JSON.parse(Buffer.concat(chunks).toString('utf8')) as { text: string }).text);
        response.writeHead(200);
        response.end('{"ok":true}');
      });
    });
    await new Promise<void>((resolve) => stub.listen(0, '127.0.0.1', resolve));

    @Module({
      imports: [
        NestLensModule.forRoot({
          watchers: {
            graphql: {
              traceFieldResolvers: true,
              resolverTracingSampleRate: 1,
              detectN1Queries: true,
              n1Threshold: 2,
            },
          },
          alerting: {
            enabled: true,
            webhooks: [
              {
                url: `http://127.0.0.1:${(stub.address() as AddressInfo).port}/hook`,
                type: 'slack',
                events: 'failures',
                throttleMs: 0,
              },
            ],
          },
        }),
        GraphQLModule.forRoot<MercuriusDriverConfig>({
          driver: MercuriusDriver,
          typeDefs: SCHEMA,
          resolvers: RESOLVERS,
          graphiql: false,
          allowBatchedQueries: true,
        }),
      ],
    })
    class BatchedApp {}

    app = await NestFactory.create<NestFastifyApplication>(BatchedApp, new FastifyAdapter(), {
      logger: false,
    });
    await app.listen(0, '127.0.0.1');
    storage = app.get<StorageInterface>(STORAGE);
  });

  afterAll(async () => {
    await app?.close();
    stub.closeAllConnections();
    await new Promise<void>((resolve) => stub.close(() => resolve()));
  });

  beforeEach(async () => {
    posts = [];
    await storage.clear();
  });

  afterEach(() => {
    vi.restoreAllMocks();
  });

  /** Sends `operations` as one batch and returns the operations recorded for it. */
  const batch = async (operations: string[]): Promise<GraphQLPayload[]> => {
    const answer = await fetch(`${await app.getUrl()}/graphql`, {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify(operations.map((query) => ({ query }))),
    });
    expect(Array.isArray(await answer.json())).toBe(true);

    await app.get(CollectorService).flush();
    const entries = await storage.find({ type: 'graphql', limit: 100 });
    return entries.map((entry) => ({ ...(entry.payload as GraphQLPayload), id: entry.requestId }));
  };

  it('records each operation of a batch apart, under the request’s one id', async () => {
    const recorded = await batch([
      'query Orders { orders { id items { id product { name } } } }',
      'query Hello { hello }',
    ]);

    const byName = new Map(recorded.map((payload) => [payload.operationName, payload]));
    expect([...byName.keys()].sort()).toEqual(['Hello', 'Orders']);
    expect(new Set(recorded.map((payload) => (payload as { id?: string }).id)).size).toBe(1);

    // The N+1 and the resolvers are the operation's own, not the batch's.
    const orders = byName.get('Orders');
    const hello = byName.get('Hello');
    expect(orders?.potentialN1?.map((warning) => warning.field)).toContain('product');
    expect(hello?.potentialN1 ?? []).toEqual([]);
    expect(orders?.resolverCount ?? 0).toBeGreaterThan(40);
    expect(hello?.resolverCount ?? 0).toBeLessThan(5);
  });

  it('keeps each operation’s errors on its own entry', async () => {
    const recorded = await batch(['query Boom { boom }', 'query Hello { hello }']);
    const byName = new Map(recorded.map((payload) => [payload.operationName, payload]));

    expect(byName.get('Boom')?.hasErrors).toBe(true);
    expect(byName.get('Hello')?.hasErrors).toBe(false);
    // Its page, so it is not counted against the next test.
    await vi.waitFor(() => expect(posts).toHaveLength(1), { timeout: 5_000 });
  });

  it('pages once for a batch two of whose operations failed, as one request', async () => {
    await batch(['query Boom { boom }', 'query Bang { bang }']);
    await vi.waitFor(() => expect(posts.length).toBeGreaterThan(0), { timeout: 5_000 });
    await new Promise((resolve) => setTimeout(resolve, 300));

    expect(posts).toHaveLength(1);
    expect(posts[0]).toMatch(/alerting probe: (boom|bang) failed/);
  });
});
