/**
 * What a resolver does is recorded under the GraphQL operation's request.
 *
 * The dashboard links a GraphQL entry to the queries, log lines and outgoing
 * calls its resolvers made through the `requestId` they share; an entry with
 * another id is one a reader cannot find from the operation. Both adapters
 * gave each operation an id of its own, while its resolvers' entries carried
 * the HTTP request's.
 *
 * Mercurius on Fastify here, with TypeORM, Nest's `Logger` and a global
 * `fetch` in one resolver. Apollo through `@nestjs/apollo` needs
 * `@as-integrations/express5`, which the library does not install; the example
 * application has it, and its e2e suite measures the same for Apollo ("records
 * what the orders resolvers did under the operation's request").
 */
import { it, expect, beforeAll, afterAll, vi } from 'vitest';
import 'reflect-metadata';
import { createServer, type Server } from 'node:http';
import type { AddressInfo } from 'node:net';
import { Injectable, Logger, Module } from '@nestjs/common';
import { NestFactory } from '@nestjs/core';
import { FastifyAdapter, NestFastifyApplication } from '@nestjs/platform-fastify';
import { GraphQLModule, Query, Resolver } from '@nestjs/graphql';
import { MercuriusDriver, MercuriusDriverConfig } from '@nestjs/mercurius';
import { TypeOrmModule } from '@nestjs/typeorm';
import { DataSource } from 'typeorm';
import { NestLensModule } from '../../nestlens.module';
import { CollectorService } from '../../core/collector.service';
import { STORAGE, StorageInterface } from '../../core/storage/storage.interface';
import { Entry } from '../../types';
import { describeMercurius } from '../support/mercurius-pairing';

const SCHEMA = 'type Query { stock: Int! }';

/** Nest's logger, printing nothing: `logger: false` would leave nothing to record. */
const silent = { log() {}, error() {}, warn() {}, debug() {}, verbose() {}, fatal() {} };

let upstreamUrl: string;

@Injectable()
@Resolver()
class StockResolver {
  private readonly logger = new Logger('StockResolver');

  constructor(private readonly dataSource: DataSource) {}

  @Query('stock')
  async stock(): Promise<number> {
    await this.dataSource.query("SELECT 'correlated-query' AS marker");
    this.logger.warn('correlated-log');
    await (await fetch(`${upstreamUrl}/correlated-call`)).text();
    return 3;
  }
}

@Module({
  imports: [
    NestLensModule.forRoot({
      enabled: true,
      watchers: { graphql: true, httpClient: true, log: true, query: true },
    }),
    TypeOrmModule.forRoot({ type: 'better-sqlite3', database: ':memory:' }),
    GraphQLModule.forRoot<MercuriusDriverConfig>({
      driver: MercuriusDriver,
      typeDefs: SCHEMA,
      graphiql: false,
    }),
  ],
  providers: [StockResolver],
})
class MercuriusApp {}

describeMercurius('a resolver’s entries and its Mercurius operation', () => {
  vi.setConfig({ testTimeout: 60_000, hookTimeout: 60_000 });

  let upstream: Server;
  let app: NestFastifyApplication;

  beforeAll(async () => {
    upstream = createServer((_req, res) => res.end('ok'));
    await new Promise<void>((resolve) => upstream.listen(0, '127.0.0.1', resolve));
    upstreamUrl = `http://127.0.0.1:${(upstream.address() as AddressInfo).port}`;

    app = await NestFactory.create<NestFastifyApplication>(MercuriusApp, new FastifyAdapter(), {
      logger: silent,
    });
    await app.listen(0, '127.0.0.1');
  });

  afterAll(async () => {
    await app?.close();
    await new Promise<void>((resolve) => upstream.close(() => resolve()));
  });

  it('share the request id', async () => {
    const answer = await fetch(`${await app.getUrl()}/graphql`, {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ query: '{ stock }' }),
    });
    expect(answer.status).toBe(200);

    await app.get(CollectorService).flush();
    const all = await app.get<StorageInterface>(STORAGE).find({ limit: 500 });
    const operation = all.find((entry) => entry.type === 'graphql');
    const sameRequest = (type: Entry['type'], marker: string): boolean[] =>
      all
        .filter((entry) => entry.type === type && JSON.stringify(entry.payload).includes(marker))
        .map((entry) => entry.requestId === operation?.requestId);

    expect(operation?.requestId).toEqual(expect.any(String));
    expect({
      query: sameRequest('query', 'correlated-query'),
      log: sameRequest('log', 'correlated-log'),
      'http-client': sameRequest('http-client', 'correlated-call'),
    }).toEqual({ query: [true], log: [true], 'http-client': [true] });
  });
});
