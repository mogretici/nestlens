/**
 * `stackTraceSanitization: 'partial'` acts in production, read from the
 * variable `authorization.environmentVariable` names — the one query
 * parameters, query plans and the dashboard's own gate read.
 *
 * It read `NODE_ENV` alone. A deployment that names its environment in
 * `APP_ENV`, and leaves `NODE_ENV` at whatever its build set, kept every
 * absolute path in every stored stack while the rest of NestLens treated it
 * as production.
 */
import { describe, it, expect, afterEach } from 'vitest';
import { INestApplication } from '@nestjs/common';
import { Test } from '@nestjs/testing';
import { NestLensModule } from '../../nestlens.module';
import { CollectorService } from '../../core/collector.service';
import { STORAGE, StorageInterface } from '../../core/storage/storage.interface';
import { ExceptionEntry } from '../../types';

const STACK = [
  'Error: boom',
  '    at Object.handler (/srv/app/dist/orders.js:42:11)',
  '    at /srv/app/dist/main.js:10:5',
].join('\n');

describe('partial stack sanitisation, by the configured environment variable', () => {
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
  });

  const storedStack = async (env: { NODE_ENV: string; APP_ENV: string }) => {
    process.env.NODE_ENV = env.NODE_ENV;
    process.env.APP_ENV = env.APP_ENV;
    const moduleRef = await Test.createTestingModule({
      imports: [
        NestLensModule.forRoot({
          enabled: true,
          authorization: { environmentVariable: 'APP_ENV', allowedEnvironments: null },
          security: { stackTraceSanitization: 'partial' },
        }),
      ],
    }).compile();
    app = moduleRef.createNestApplication({ logger: false });
    await app.init();

    await app.get(CollectorService).collectImmediate('exception', {
      name: 'Error',
      message: 'boom',
      stack: STACK,
      cause: { name: 'TypeError', message: 'boom', stack: STACK },
    });
    const [entry] = (await app
      .get<StorageInterface>(STORAGE)
      .find({ type: 'exception' })) as ExceptionEntry[];
    return entry.payload;
  };

  it('drops the paths where APP_ENV says production, whatever NODE_ENV says', async () => {
    const payload = await storedStack({ NODE_ENV: 'development', APP_ENV: 'production' });

    expect(payload.stack).not.toContain('/srv/app');
    expect(payload.cause?.stack).not.toContain('/srv/app');
    expect(payload.stack).toContain('Object.handler');
  });

  it('keeps them where APP_ENV says development, whatever NODE_ENV says', async () => {
    const payload = await storedStack({ NODE_ENV: 'production', APP_ENV: 'development' });

    expect(payload.stack).toContain('/srv/app');
  });
});
