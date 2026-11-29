/**
 * An application's exception filter answers a GraphQL resolver's exception,
 * not NestLens's.
 *
 * Nest hands a resolver's exception to its global filters, last-registered
 * first, and the answer is what the chosen filter returns — commonly a
 * `GraphQLError` with the application's message and `extensions.code`. An
 * application catch-all provided as `APP_FILTER` in its root module is
 * registered before NestLens's, so NestLens's was tried first, rethrew, and
 * the application's filter never ran: measured on Mercurius and Fastify, its
 * message and code were gone from the answer.
 */
import { it, expect, beforeAll, afterAll, vi } from 'vitest';
import 'reflect-metadata';
import { ArgumentsHost, Catch, Injectable, Module } from '@nestjs/common';
import { APP_FILTER, NestFactory } from '@nestjs/core';
import { FastifyAdapter, NestFastifyApplication } from '@nestjs/platform-fastify';
import { GqlExceptionFilter, GraphQLModule, Query, Resolver } from '@nestjs/graphql';
import { MercuriusDriver, MercuriusDriverConfig } from '@nestjs/mercurius';
import { GraphQLError } from 'graphql';
import { NestLensModule } from '../../nestlens.module';
import { describeMercurius } from '../support/mercurius-pairing';

@Catch()
class AppGraphQLFilter implements GqlExceptionFilter {
  catch(_exception: unknown, _host: ArgumentsHost): GraphQLError {
    return new GraphQLError('handled by the application', {
      extensions: { code: 'APP_CODE' },
    });
  }
}

@Injectable()
@Resolver()
class FailingResolver {
  @Query('fail')
  fail(): string {
    throw new Error('the resolver failed');
  }
}

@Module({
  imports: [
    NestLensModule.forRoot({ enabled: true, watchers: { graphql: true } }),
    GraphQLModule.forRoot<MercuriusDriverConfig>({
      driver: MercuriusDriver,
      typeDefs: 'type Query { fail: String }',
      graphiql: false,
    }),
  ],
  providers: [FailingResolver, { provide: APP_FILTER, useClass: AppGraphQLFilter }],
})
class AppModule {}

describeMercurius('a GraphQL exception under an application filter', () => {
  vi.setConfig({ testTimeout: 60_000, hookTimeout: 60_000 });

  let app: NestFastifyApplication;

  beforeAll(async () => {
    app = await NestFactory.create<NestFastifyApplication>(AppModule, new FastifyAdapter(), {
      logger: false,
    });
    await app.listen(0, '127.0.0.1');
  });

  afterAll(async () => {
    await app?.close();
  });

  it("answers with the application filter's error", async () => {
    const answer = await fetch(`${await app.getUrl()}/graphql`, {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ query: '{ fail }' }),
    });
    const body = (await answer.json()) as {
      errors?: { message: string; extensions?: { code?: string } }[];
    };

    expect(body.errors?.[0]).toMatchObject({
      message: 'handled by the application',
      extensions: { code: 'APP_CODE' },
    });
  });
});
