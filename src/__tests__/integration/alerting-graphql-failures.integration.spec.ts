/**
 * What a GraphQL resolver's error pages, on a `'failures'` webhook, on
 * Mercurius.
 *
 * The GraphQL watcher records what a resolver threw as an `exception` entry,
 * and `'failures'` announced every exception entry: a resolver refusing a
 * session with an `UnauthorizedException` paged, and anyone can send one.
 * An application reported working around it with a `filter` of its own.
 *
 * An exception entry for a resolver now carries the status its error stands
 * for — `extensions.http.status`, an HttpException's status, Apollo's
 * `extensions.code`, else 500 — and pages only from 500. A request is one
 * failure however many of its resolvers fail, so one operation pages once —
 * and with an application logger NestLens records, the `error` line Nest
 * logs for a resolver's crash is part of the same failure.
 */
import { describe, it, expect, afterEach, beforeEach, vi } from 'vitest';
import 'reflect-metadata';
import {
  ForbiddenException,
  INestApplication,
  Injectable,
  Logger,
  LoggerService,
  Module,
  NotFoundException,
  UnauthorizedException,
} from '@nestjs/common';
import { NestFactory } from '@nestjs/core';
import { FastifyAdapter, NestFastifyApplication } from '@nestjs/platform-fastify';
import { GraphQLModule, Query, Resolver } from '@nestjs/graphql';
import { MercuriusDriver, MercuriusDriverConfig } from '@nestjs/mercurius';
import { GraphQLError } from 'graphql';
import { createServer, IncomingMessage, Server, ServerResponse } from 'http';
import { AddressInfo } from 'net';
import { NestLensModule } from '../../nestlens.module';
import { CollectorService } from '../../core/collector.service';
import { STORAGE, StorageInterface } from '../../core/storage/storage.interface';
import { ExceptionEntry } from '../../types';
import { describeMercurius } from '../support/mercurius-pairing';

const SENTINEL = 'alerting probe: sentinel';
const SERVER_FAILURE = 'alerting probe: a resolver failed';
const OTHER_FAILURE = 'alerting probe: another resolver failed';

const SCHEMA = `
  type Query {
    serverFailure: Boolean
    otherFailure: Boolean
    unauthorized: Boolean
    forbidden: Boolean
    notFound: Boolean
    badInput: Boolean
  }
`;

/** An application's logger, printing nothing: what NestLens records through it is what counts. */
const silentLogger = (): LoggerService => ({
  log: () => undefined,
  error: () => undefined,
  warn: () => undefined,
  debug: () => undefined,
  verbose: () => undefined,
  fatal: () => undefined,
});

@Injectable()
@Resolver()
class ProbeResolver {
  private readonly logger = new Logger(ProbeResolver.name);

  @Query('serverFailure')
  serverFailure(): boolean {
    // What a resolver does before it gives up: says so at `error`.
    this.logger.error(SERVER_FAILURE);
    throw new TypeError(SERVER_FAILURE);
  }

  @Query('otherFailure')
  otherFailure(): boolean {
    throw new Error(OTHER_FAILURE);
  }

  @Query('unauthorized')
  unauthorized(): boolean {
    throw new UnauthorizedException();
  }

  @Query('forbidden')
  forbidden(): boolean {
    throw new ForbiddenException();
  }

  @Query('notFound')
  notFound(): boolean {
    throw new NotFoundException('no such outfit');
  }

  @Query('badInput')
  badInput(): boolean {
    throw new GraphQLError('the size is not one we sell', {
      extensions: { code: 'BAD_USER_INPUT' },
    });
  }
}

type Logging = 'no logger' | "the application's logger";

describe.each(['no logger', "the application's logger"] as const)('with %s', (logging: Logging) => {
  describeMercurius('a failures webhook, on a GraphQL API', () => {
    vi.setConfig({ testTimeout: 60_000, hookTimeout: 60_000 });

    let stub: Server;
    let posts: string[];
    let app: INestApplication | undefined;

    beforeEach(async () => {
      posts = [];
      stub = createServer((incoming: IncomingMessage, response: ServerResponse) => {
        const chunks: Buffer[] = [];
        incoming.on('data', (chunk: Buffer) => chunks.push(chunk));
        incoming.on('end', () => {
          const body = JSON.parse(Buffer.concat(chunks).toString('utf8')) as { text?: string };
          posts.push(body.text ?? '');
          response.writeHead(200);
          response.end('{"ok":true}');
        });
      });
      await new Promise<void>((resolve) => stub.listen(0, '127.0.0.1', resolve));
    });

    afterEach(async () => {
      await app?.close();
      app = undefined;
      stub.closeAllConnections();
      await new Promise<void>((resolve) => stub.close(() => resolve()));
    });

    const start = async (): Promise<INestApplication> => {
      @Module({
        imports: [
          NestLensModule.forRoot({
            watchers: { graphql: true },
            alerting: {
              enabled: true,
              webhooks: [
                {
                  url: `http://127.0.0.1:${(stub.address() as AddressInfo).port}/hook`,
                  type: 'slack',
                  events: 'failures',
                  throttleMs: 5 * 60 * 1000,
                },
              ],
            },
          }),
          GraphQLModule.forRoot<MercuriusDriverConfig>({
            driver: MercuriusDriver,
            typeDefs: SCHEMA,
            graphiql: false,
          }),
        ],
        providers: [ProbeResolver],
      })
      class ProbeModule {}

      const created = await NestFactory.create<NestFastifyApplication>(
        ProbeModule,
        new FastifyAdapter(),
        { logger: logging === 'no logger' ? false : silentLogger() },
      );
      await created.listen(0, '127.0.0.1');
      return created;
    };

    const ask = async (query: string): Promise<void> => {
      await fetch(`${await app!.getUrl()}/graphql`, {
        method: 'POST',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify({ query }),
      });
    };

    /**
     * Every page the stand-in received for `query`, once a sentinel sent after
     * it has arrived: an alert the operation caused is dispatched before the
     * sentinel's.
     */
    const pagesFor = async (query: string): Promise<string[]> => {
      app = await start();
      await ask(query);

      const collector = app.get(CollectorService);
      await collector.flush();
      await collector.collectImmediate('exception', { name: 'Error', message: SENTINEL });
      await vi.waitFor(() => expect(posts.some((text) => text.includes(SENTINEL))).toBe(true), {
        timeout: 5_000,
        interval: 20,
      });
      await new Promise((resolve) => setTimeout(resolve, 200));
      return posts.filter((text) => !text.includes(SENTINEL));
    };

    it('pages once for a resolver that fails unexpectedly', async () => {
      const pages = await pagesFor('query ServerFailure { serverFailure }');

      expect(pages).toHaveLength(1);
      expect(pages[0]).toContain(SERVER_FAILURE);
    });

    it('pages once for an operation two of whose resolvers fail', async () => {
      expect(await pagesFor('query Both { serverFailure otherFailure }')).toHaveLength(1);
    });

    it('pages for the failure and not the refusal when one operation carries both', async () => {
      const pages = await pagesFor('query Mixed { unauthorized serverFailure }');

      expect(pages).toHaveLength(1);
      expect(pages[0]).toContain(SERVER_FAILURE);
    });

    describe.each([
      ['a refused session', 'query Unauthorized { unauthorized }'],
      ['a forbidden field', 'query Forbidden { forbidden }'],
      ['a missing record', 'query NotFound { notFound }'],
      ['input the resolver refuses', 'query BadInput { badInput }'],
    ])('%s', (_case, query) => {
      it('never pages', async () => {
        expect(await pagesFor(query)).toEqual([]);
      });
    });

    it('records each exception with the status its error stands for', async () => {
      app = await start();
      await ask('query All { serverFailure unauthorized forbidden notFound badInput }');

      const storage = app.get<StorageInterface>(STORAGE);
      await vi.waitFor(
        async () => {
          await app!.get(CollectorService).flush();
          expect(await storage.find({ type: 'exception' })).toHaveLength(5);
        },
        { timeout: 10_000, interval: 20 },
      );
      const exceptions = (await storage.find({ type: 'exception' })) as ExceptionEntry[];
      const statusByField = Object.fromEntries(
        exceptions.map(({ payload }) => [payload.context?.split(' ').pop(), payload.status]),
      );

      expect(statusByField).toEqual({
        serverFailure: 500,
        unauthorized: 401,
        forbidden: 403,
        notFound: 404,
        badInput: 400,
      });
    });
  });
});
