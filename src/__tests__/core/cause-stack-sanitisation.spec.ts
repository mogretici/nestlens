/**
 * An exception's cause carries a stack of its own, and it is held to
 * `security.stackTraceSanitization` like the exception's.
 *
 * The collector sanitised the payload's top-level `stack` alone, so with
 * `full` an exception stored no trace and its cause stored its whole one —
 * the deployment directory included — and the dashboard was about to show it.
 */
import { describe, it, expect, afterEach } from 'vitest';
import { INestApplication } from '@nestjs/common';
import { Test } from '@nestjs/testing';
import { NestLensModule } from '../../nestlens.module';
import { CollectorService } from '../../core/collector.service';
import { STORAGE, StorageInterface } from '../../core/storage/storage.interface';
import { ExceptionEntry } from '../../types';

const STACK = [
  'Error: the upstream answered garbage',
  '    at Object.handler (/srv/app/dist/orders.js:42:11)',
  '    at /srv/app/dist/main.js:10:5',
].join('\n');

describe("an exception cause's stack", () => {
  const savedEnv = process.env.NODE_ENV;
  let app: INestApplication | undefined;

  afterEach(async () => {
    await app?.close();
    app = undefined;
    process.env.NODE_ENV = savedEnv;
  });

  const stored = async (mode: 'none' | 'partial' | 'full'): Promise<ExceptionEntry['payload']> => {
    process.env.NODE_ENV = 'production';
    const moduleRef = await Test.createTestingModule({
      imports: [
        NestLensModule.forRoot({
          enabled: true,
          authorization: { allowedEnvironments: null },
          security: { stackTraceSanitization: mode },
        }),
      ],
    }).compile();
    app = moduleRef.createNestApplication({ logger: false });
    await app.init();

    await app.get(CollectorService).collectImmediate('exception', {
      name: 'BadGatewayException',
      message: 'Bad Gateway',
      stack: STACK,
      cause: { name: 'TypeError', message: 'the upstream answered garbage', stack: STACK },
    });
    const [entry] = (await app
      .get<StorageInterface>(STORAGE)
      .find({ type: 'exception' })) as ExceptionEntry[];
    return entry.payload;
  };

  it.each(['partial', 'full', 'none'] as const)(
    'is sanitised as the exception’s is, with %s',
    async (mode) => {
      const payload = await stored(mode);

      expect(payload.cause?.stack).toBe(payload.stack);
    },
  );

  it('keeps no path with partial', async () => {
    expect((await stored('partial')).cause?.stack).not.toContain('/srv/app');
  });
});
