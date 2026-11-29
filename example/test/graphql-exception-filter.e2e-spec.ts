/**
 * Apollo answers a resolver's exception with the application's filter, not
 * NestLens's.
 *
 * An application catch-all provided as `APP_FILTER` in its root module is
 * registered before NestLens's, so Nest tries NestLens's first. It used to
 * rethrow, and the application's filter — which returns the `GraphQLError` its
 * clients read — never ran.
 */
import { describe, it, expect, beforeAll, afterAll } from 'vitest';
import { Catch, INestApplication, Module } from '@nestjs/common';
import { APP_FILTER, NestFactory } from '@nestjs/core';
import {
  GqlExceptionFilter,
  GraphQLModule,
  Query,
  Resolver,
} from '@nestjs/graphql';
import { ApolloDriver, ApolloDriverConfig } from '@nestjs/apollo';
import { GraphQLError } from 'graphql';
import request from 'supertest';
import type { App } from 'supertest/types';
import { NestLensModule } from 'nestlens';

@Catch()
class AppGraphQLFilter implements GqlExceptionFilter {
  catch(): GraphQLError {
    return new GraphQLError('handled by the application', {
      extensions: { code: 'APP_CODE' },
    });
  }
}

@Resolver()
class FailingResolver {
  @Query(() => String, { nullable: true })
  fail(): string {
    throw new Error('the resolver failed');
  }
}

@Module({
  imports: [
    NestLensModule.forRoot({ enabled: true, watchers: { graphql: true } }),
    GraphQLModule.forRoot<ApolloDriverConfig>({
      driver: ApolloDriver,
      autoSchemaFile: true,
    }),
  ],
  providers: [
    FailingResolver,
    { provide: APP_FILTER, useClass: AppGraphQLFilter },
  ],
})
class FilteredModule {}

describe('a GraphQL exception under an application filter, on Apollo', () => {
  let app: INestApplication<App>;

  beforeAll(async () => {
    app = await NestFactory.create<INestApplication<App>>(FilteredModule, {
      logger: false,
    });
    await app.listen(0, '127.0.0.1');
  });

  afterAll(async () => {
    await app?.close();
  });

  it("answers with the application filter's error", async () => {
    const answer = await request(app.getHttpServer())
      .post('/graphql')
      .send({ query: '{ fail }' });

    expect((answer.body as { errors?: unknown[] }).errors?.[0]).toMatchObject({
      message: 'handled by the application',
      extensions: { code: 'APP_CODE' },
    });
  });
});
