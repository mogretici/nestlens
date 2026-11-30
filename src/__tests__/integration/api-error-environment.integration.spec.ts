/**
 * What NestLens's own API says about a failure of its own, by the environment
 * `authorization.environmentVariable` names.
 *
 * Outside production a 500 carries the error's message and stack, which is
 * what a developer looking at the dashboard needs. The filter decided
 * production from `NODE_ENV` alone, while the dashboard's own gate, query
 * plans and parameters read the configured variable: a deployment that names
 * its environment in `APP_ENV` and leaves `NODE_ENV` unset sent the stack —
 * absolute paths and all — to whoever the dashboard let in.
 */
import { describe, it, expect, afterEach, vi } from 'vitest';
import { INestApplication } from '@nestjs/common';
import { Test } from '@nestjs/testing';
import { NestLensModule } from '../../nestlens.module';
import { STORAGE, StorageInterface } from '../../core/storage/storage.interface';

const FAILURE = 'storage read failed at /srv/app/dist/storage.js:42';

describe("NestLens's API answering a failure of its own", () => {
  vi.setConfig({ testTimeout: 30_000, hookTimeout: 30_000 });

  const saved = { node: process.env.NODE_ENV, app: process.env.APP_ENV };
  let app: INestApplication | undefined;

  afterEach(async () => {
    await app?.close();
    app = undefined;
    for (const [name, value] of [
      ['NODE_ENV', saved.node],
      ['APP_ENV', saved.app],
    ] as const) {
      if (value === undefined) delete process.env[name];
      else process.env[name] = value;
    }
    vi.restoreAllMocks();
  });

  const failingRead = async (env: {
    NODE_ENV?: string;
    APP_ENV: string;
  }): Promise<{ status: number; error: { message?: string; stack?: string } }> => {
    if (env.NODE_ENV === undefined) delete process.env.NODE_ENV;
    else process.env.NODE_ENV = env.NODE_ENV;
    process.env.APP_ENV = env.APP_ENV;

    const moduleRef = await Test.createTestingModule({
      imports: [
        NestLensModule.forRoot({
          enabled: true,
          authorization: { environmentVariable: 'APP_ENV', allowedEnvironments: null },
        }),
      ],
    }).compile();
    app = moduleRef.createNestApplication({ logger: false });
    await app.listen(0, '127.0.0.1');

    const storage = app.get<StorageInterface>(STORAGE);
    vi.spyOn(storage, 'findWithCursor').mockRejectedValue(new Error(FAILURE));

    const answer = await fetch(`${await app.getUrl()}/nestlens/__nestlens__/api/entries`);
    const body = (await answer.json()) as { error: { message?: string; stack?: string } };
    return { status: answer.status, error: body.error };
  };

  it('sends no stack and no message where APP_ENV says production, NODE_ENV unset', async () => {
    const { status, error } = await failingRead({ APP_ENV: 'production' });

    expect(status).toBe(500);
    expect(error.stack).toBeUndefined();
    expect(JSON.stringify(error)).not.toContain('/srv/app');
  });

  it('sends both where APP_ENV says development, whatever NODE_ENV says', async () => {
    const { status, error } = await failingRead({ NODE_ENV: 'production', APP_ENV: 'development' });

    expect(status).toBe(500);
    expect(error.message).toBe(FAILURE);
    expect(error.stack).toContain(FAILURE);
  });
});
