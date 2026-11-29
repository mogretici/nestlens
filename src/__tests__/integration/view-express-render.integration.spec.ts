/**
 * `@Render()` on Express is recorded, in an application and in its tests.
 *
 * The documented setup provided the Express instance with
 * `useFactory: (host: HttpAdapterHost) => host.httpAdapter.getInstance()`. A
 * factory runs when the module's providers are built. `NestFactory.create()`
 * has attached the HTTP adapter by then; `@nestjs/testing` has not — it
 * attaches it in `createNestApplication()`, after `compile()` — so the same
 * module failed to compile in the application's own e2e tests with "Cannot
 * read properties of undefined (reading 'getInstance')".
 *
 * Providing the `HttpAdapterHost` itself works in both: the watcher reads the
 * Express instance from it when it attaches, in `onModuleInit`, and both
 * bootstraps have the adapter in place by then.
 *
 * Following AAA (Arrange-Act-Assert).
 */
import { describe, it, expect, afterAll, afterEach } from 'vitest';
import { mkdtempSync, rmSync, writeFileSync } from 'fs';
import { tmpdir } from 'os';
import { join } from 'path';
import { Controller, Get, INestApplication, Module, Render } from '@nestjs/common';
import { HttpAdapterHost, NestFactory } from '@nestjs/core';
import type { NestExpressApplication } from '@nestjs/platform-express';
import { Test } from '@nestjs/testing';
import request from 'supertest';
import { NestLensModule } from '../../nestlens.module';
import { CollectorService } from '../../core/collector.service';
import { STORAGE } from '../../core/storage';
import { NESTLENS_VIEW_ENGINE } from '../../watchers/view.watcher';
import type { ViewEntry } from '../../types';

@Controller()
class PageController {
  @Get('page')
  @Render('page')
  page(): { title: string } {
    return { title: 'Hello' };
  }
}

@Module({
  imports: [NestLensModule.forRoot({ watchers: { view: true } })],
  controllers: [PageController],
  providers: [{ provide: NESTLENS_VIEW_ENGINE, useExisting: HttpAdapterHost }],
})
class AppModule {}

/** Express looks a view's file up before it renders it, so there is one. */
const VIEWS = mkdtempSync(join(tmpdir(), 'nestlens-views-'));
writeFileSync(join(VIEWS, 'page.tpl'), '');

afterAll(() => rmSync(VIEWS, { recursive: true, force: true }));

/** A view engine of one line, so nothing but Express's own render is involved. */
const withEngine = (app: INestApplication): void => {
  const express = app as NestExpressApplication;
  express.engine('tpl', (_path: string, locals: object, done: (e: unknown, out?: string) => void) =>
    done(null, `<h1>${(locals as { title: string }).title}</h1>`),
  );
  express.setViewEngine('tpl');
  express.setBaseViewsDir(VIEWS);
};

const views = async (app: INestApplication): Promise<ViewEntry['payload'][]> => {
  await (app.get(CollectorService) as unknown as { flush: () => Promise<void> }).flush();
  const storage = app.get(STORAGE) as {
    find: (filter: { type: string; limit: number }) => Promise<ViewEntry[]>;
  };
  return (await storage.find({ type: 'view', limit: 10 })).map((entry) => entry.payload);
};

let app: INestApplication | undefined;

afterEach(async () => {
  await app?.close();
  app = undefined;
});

describe('Express rendering, with the HttpAdapterHost provided', () => {
  it('compiles under @nestjs/testing and records a @Render()', async () => {
    const moduleRef = await Test.createTestingModule({ imports: [AppModule] }).compile();
    app = moduleRef.createNestApplication();
    withEngine(app);
    await app.listen(0, '127.0.0.1');

    const response = await request(app.getHttpServer()).get('/page');

    expect(response.text).toBe('<h1>Hello</h1>');
    expect(await views(app)).toEqual([
      expect.objectContaining({ template: 'page', status: 'rendered' }),
    ]);
  });

  it('records a @Render() in an application built by NestFactory', async () => {
    app = await NestFactory.create(AppModule, { logger: false });
    withEngine(app);
    await app.listen(0, '127.0.0.1');

    const response = await request(app.getHttpServer()).get('/page');

    expect(response.text).toBe('<h1>Hello</h1>');
    expect(await views(app)).toEqual([
      expect.objectContaining({ template: 'page', status: 'rendered' }),
    ]);
  });
});
