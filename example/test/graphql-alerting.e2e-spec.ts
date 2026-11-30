/**
 * What a resolver's error pages on a `'failures'` webhook, on Apollo.
 *
 * Nest's Apollo driver answers a resolver's exception with a 200 and the
 * error in the body, so a refusal and a crash look alike on the wire. The
 * exception entry NestLens records carries the status the error stands for,
 * and `'failures'` pages only from 500 — and once per request, however many
 * of its resolvers failed.
 */
import { describe, it, expect, beforeEach, afterEach } from 'vitest';
import {
  ForbiddenException,
  INestApplication,
  Module,
  NotFoundException,
  UnauthorizedException,
} from '@nestjs/common';
import { NestFactory } from '@nestjs/core';
import { GraphQLModule, Query, Resolver } from '@nestjs/graphql';
import { ApolloDriver, ApolloDriverConfig } from '@nestjs/apollo';
import { GraphQLError } from 'graphql';
import { createServer, IncomingMessage, Server, ServerResponse } from 'http';
import { AddressInfo } from 'net';
import request from 'supertest';
import type { App } from 'supertest/types';
import { CollectorService, NestLensModule, STORAGE } from 'nestlens';
import type { StorageInterface } from 'nestlens';

const SENTINEL = 'alerting probe: sentinel';
const SERVER_FAILURE = 'alerting probe: a resolver failed';
const OTHER_FAILURE = 'alerting probe: another resolver failed';

@Resolver()
class ProbeResolver {
  @Query(() => Boolean, { nullable: true })
  sentinel(): boolean {
    throw new Error(SENTINEL);
  }

  @Query(() => Boolean, { nullable: true })
  serverFailure(): boolean {
    throw new TypeError(SERVER_FAILURE);
  }

  @Query(() => Boolean, { nullable: true })
  otherFailure(): boolean {
    throw new Error(OTHER_FAILURE);
  }

  @Query(() => Boolean, { nullable: true })
  unauthorized(): boolean {
    throw new UnauthorizedException();
  }

  @Query(() => Boolean, { nullable: true })
  forbidden(): boolean {
    throw new ForbiddenException();
  }

  @Query(() => Boolean, { nullable: true })
  notFound(): boolean {
    throw new NotFoundException('no such product');
  }

  @Query(() => Boolean, { nullable: true })
  badInput(): boolean {
    throw new GraphQLError('that size is not sold', {
      extensions: { code: 'BAD_USER_INPUT' },
    });
  }
}

const until = async (condition: () => boolean): Promise<void> => {
  const deadline = Date.now() + 5_000;
  while (!condition() && Date.now() < deadline) {
    await new Promise((resolve) => setTimeout(resolve, 20));
  }
};

describe('a failures webhook, on an Apollo GraphQL API', () => {
  let stub: Server;
  let posts: string[];
  let app: INestApplication<App> | undefined;

  beforeEach(async () => {
    posts = [];
    stub = createServer(
      (incoming: IncomingMessage, response: ServerResponse) => {
        const chunks: Buffer[] = [];
        incoming.on('data', (chunk: Buffer) => chunks.push(chunk));
        incoming.on('end', () => {
          const body = JSON.parse(Buffer.concat(chunks).toString('utf8')) as {
            text?: string;
          };
          posts.push(body.text ?? '');
          response.writeHead(200);
          response.end('{"ok":true}');
        });
      },
    );
    await new Promise<void>((resolve) => stub.listen(0, '127.0.0.1', resolve));
  });

  afterEach(async () => {
    await app?.close();
    app = undefined;
    stub.closeAllConnections();
    await new Promise<void>((resolve) => stub.close(() => resolve()));
  });

  /** Every page `query` caused, once a sentinel failure sent after it has arrived. */
  const pagesFor = async (
    query: string | { query: string }[],
  ): Promise<string[]> => {
    const port = (stub.address() as AddressInfo).port;

    @Module({
      imports: [
        NestLensModule.forRoot({
          enabled: true,
          watchers: { graphql: true },
          alerting: {
            enabled: true,
            webhooks: [
              {
                url: `http://127.0.0.1:${port}/hook`,
                type: 'slack',
                events: 'failures',
                throttleMs: 5 * 60 * 1000,
              },
            ],
          },
        }),
        GraphQLModule.forRoot<ApolloDriverConfig>({
          driver: ApolloDriver,
          autoSchemaFile: true,
          allowBatchedHttpRequests: true,
        }),
      ],
      providers: [ProbeResolver],
    })
    class ProbeModule {}

    app = await NestFactory.create<INestApplication<App>>(ProbeModule, {
      logger: false,
    });
    await app.listen(0, '127.0.0.1');

    await request(app.getHttpServer())
      .post('/graphql')
      .send(typeof query === 'string' ? { query } : query);
    await request(app.getHttpServer())
      .post('/graphql')
      .send({ query: 'query Sentinel { sentinel }' });
    await until(() => posts.some((text) => text.includes(SENTINEL)));
    await new Promise((resolve) => setTimeout(resolve, 200));

    expect(posts.some((text) => text.includes(SENTINEL))).toBe(true);
    return posts.filter((text) => !text.includes(SENTINEL));
  };

  it('pages once for a resolver that fails unexpectedly', async () => {
    const pages = await pagesFor('query ServerFailure { serverFailure }');

    expect(pages).toHaveLength(1);
    expect(pages[0]).toContain(SERVER_FAILURE);
  });

  it('pages once for an operation two of whose resolvers fail', async () => {
    expect(
      await pagesFor('query Both { serverFailure otherFailure }'),
    ).toHaveLength(1);
  });

  // A batch is one HTTP request: its operations share its id, and page once.
  it('pages once for a batch two of whose operations fail', async () => {
    const pages = await pagesFor([
      { query: 'query First { serverFailure }' },
      { query: 'query Second { otherFailure }' },
    ]);

    expect(pages).toHaveLength(1);
    await app!.get(CollectorService, { strict: false }).flush();
    const operations = await app!
      .get<StorageInterface>(STORAGE)
      .find({ type: 'graphql', limit: 100 });
    const batched = operations.filter(({ payload }) =>
      ['First', 'Second'].includes(
        (payload as { operationName?: string }).operationName ?? '',
      ),
    );
    expect(batched).toHaveLength(2);
    expect(new Set(batched.map(({ requestId }) => requestId)).size).toBe(1);
  });

  it('pages for the failure and not the refusal when one operation carries both', async () => {
    const pages = await pagesFor('query Mixed { unauthorized serverFailure }');

    expect(pages).toHaveLength(1);
    expect(pages[0]).toContain(SERVER_FAILURE);
  });

  it.each([
    ['a refused session', 'query Unauthorized { unauthorized }'],
    ['a forbidden field', 'query Forbidden { forbidden }'],
    ['a missing record', 'query NotFound { notFound }'],
    ['input the resolver refuses', 'query BadInput { badInput }'],
  ])('never pages for %s', async (_case, query) => {
    expect(await pagesFor(query)).toEqual([]);
  });
});
