/**
 * What the request watcher records of the GraphQL endpoint itself.
 *
 * The GraphQL page says `captureVariables: false` keeps an operation's
 * variables off every entry NestLens makes of it. That holds only if the
 * request watcher, whose `captureBody` is a separate option, records no entry
 * for the POST that carried them. Measured here on Mercurius, with a plain
 * resolver map and with a Nest `@Resolver`; Apollo needs
 * `@as-integrations/express5`, which only the example application installs,
 * and `e2e/tests/not-captured.spec.ts` measures it there.
 */
import { it, expect, afterAll, vi } from 'vitest';
import { INestApplication, Module } from '@nestjs/common';
import { NestFactory } from '@nestjs/core';
import { FastifyAdapter, NestFastifyApplication } from '@nestjs/platform-fastify';
import { Args, GraphQLModule, Query, Resolver } from '@nestjs/graphql';
import { MercuriusDriver, MercuriusDriverConfig } from '@nestjs/mercurius';
import { CollectorService } from '../../core/collector.service';
import { NestLensModule } from '../../nestlens.module';
import { STORAGE, StorageInterface } from '../../core/storage/storage.interface';
import { describeMercurius } from '../support/mercurius-pairing';

const SCHEMA = `type Query { hello(name: String): String! }`;
const RESOLVERS = {
  Query: { hello: (_root: unknown, args: { name?: string }) => `hello ${args.name ?? 'world'}` },
};

const nestlens = () =>
  NestLensModule.forRoot({
    watchers: { request: true, graphql: { captureVariables: false } },
  });

/**
 * The same field through Nest's own resolver, which is the path the global
 * interceptors run on: Nest calls them in the `graphql` context, and the
 * request watcher records only the `http` one.
 */
@Resolver()
class HelloResolver {
  @Query()
  hello(@Args('name') name?: string): string {
    return `hello ${name ?? 'world'}`;
  }
}

const SECRET = 'variable-value-4f2a';
const OPERATION = JSON.stringify({
  query: 'query Hi($name: String) { hello(name: $name) }',
  variables: { name: SECRET },
});

/** Every stored entry, of every type. */
const everything = async (app: INestApplication): Promise<{ type: string; payload: unknown }[]> => {
  await app.get(CollectorService).flush();
  return app.get<StorageInterface>(STORAGE).find({ limit: 1000 });
};

const expectNoRequestEntryAndNoVariables = async (app: INestApplication): Promise<void> => {
  const entries = await everything(app);

  expect(entries.filter((entry) => entry.type === 'graphql')).toHaveLength(1);
  expect(entries.filter((entry) => entry.type === 'request')).toEqual([]);
  expect(JSON.stringify(entries)).not.toContain(SECRET);
};

describeMercurius('the GraphQL endpoint on Mercurius (Fastify)', () => {
  vi.setConfig({ testTimeout: 60_000, hookTimeout: 60_000 });
  let app: NestFastifyApplication;

  afterAll(async () => {
    await app?.close();
  });

  it('gets no request entry, so captureVariables: false keeps the variables out of storage', async () => {
    @Module({
      imports: [
        nestlens(),
        GraphQLModule.forRoot<MercuriusDriverConfig>({
          driver: MercuriusDriver,
          typeDefs: SCHEMA,
          resolvers: RESOLVERS,
          graphiql: false,
        }),
      ],
    })
    class MercuriusApp {}

    app = await NestFactory.create<NestFastifyApplication>(MercuriusApp, new FastifyAdapter(), {
      logger: false,
    });
    await app.init();
    await app.getHttpAdapter().getInstance().ready();

    const answer = await app.inject({
      method: 'POST',
      url: '/graphql',
      payload: OPERATION,
      headers: { 'content-type': 'application/json' },
    });
    expect(answer.json()).toEqual({ data: { hello: `hello ${SECRET}` } });

    await expectNoRequestEntryAndNoVariables(app);
  });

  it('gets none through a Nest @Resolver either, where the interceptors do run', async () => {
    await app?.close();

    @Module({
      imports: [
        nestlens(),
        GraphQLModule.forRoot<MercuriusDriverConfig>({
          driver: MercuriusDriver,
          typeDefs: SCHEMA,
          graphiql: false,
        }),
      ],
      providers: [HelloResolver],
    })
    class ResolverApp {}

    app = await NestFactory.create<NestFastifyApplication>(ResolverApp, new FastifyAdapter(), {
      logger: false,
    });
    await app.init();
    await app.getHttpAdapter().getInstance().ready();

    const answer = await app.inject({
      method: 'POST',
      url: '/graphql',
      payload: OPERATION,
      headers: { 'content-type': 'application/json' },
    });
    expect(answer.json()).toEqual({ data: { hello: `hello ${SECRET}` } });

    await expectNoRequestEntryAndNoVariables(app);
  });
});
