/**
 * A thrown object is described with its credentials masked.
 *
 * An application can throw a plain object, or give an exception one as its
 * cause, and NestLens describes it by its contents: JSON, in `message`. That
 * is a field NestLens owns, which a term masks only by its exact name, so the
 * object's own keys were never matched. Measured with the default
 * configuration:
 *
 * ```text
 * throw new BadRequestException('bad', { cause: { userId: 1, password: 'hunter2' } })
 *   -> cause.message '{"userId":1,"password":"hunter2"}'
 * throw { userId: 1, password: 'hunter3' }
 *   -> message '{"userId":1,"password":"hunter3"}'
 * ```
 *
 * The object is masked by the body and query terms before it is described.
 */
import { describe, it, expect, beforeAll, afterAll, vi } from 'vitest';
import 'reflect-metadata';
import { BadRequestException, Controller, Get, INestApplication, Module } from '@nestjs/common';
import { NestFactory } from '@nestjs/core';
import { ExpressAdapter } from '@nestjs/platform-express';
import request from 'supertest';
import { NestLensModule } from '../../nestlens.module';
import { CollectorService } from '../../core/collector.service';
import { STORAGE, StorageInterface } from '../../core/storage/storage.interface';
import { Entry, ExceptionEntry, RequestEntry } from '../../types';
import { describeThrown } from '../../watchers/thrown-value';

@Controller('thrown')
class ThrownController {
  @Get('cause')
  cause(): never {
    throw new BadRequestException('bad', { cause: { userId: 1, password: 'hunter2' } });
  }

  @Get('object')
  object(): never {
    throw { userId: 1, password: 'hunter3' };
  }

  @Get('nested')
  nested(): never {
    throw { order: 7, customer: { name: 'Ada', apiKey: 'hunter4' }, tokens: ['hunter5'] };
  }

  @Get('error-cause')
  errorCause(): never {
    throw new BadRequestException('bad', { cause: new Error('the upstream refused') });
  }

  @Get('configured')
  configured(): never {
    throw { tenantRef: 'hunter6', region: 'eu' };
  }
}

@Module({
  imports: [
    NestLensModule.forRoot({
      enabled: true,
      security: { dataMasking: { sensitiveParams: ['tenantRef'] } },
    }),
  ],
  controllers: [ThrownController],
})
class AppModule {}

describe('a thrown object, described', () => {
  vi.setConfig({ testTimeout: 30_000, hookTimeout: 30_000 });

  let app: INestApplication;

  beforeAll(async () => {
    app = await NestFactory.create(AppModule, new ExpressAdapter(), { logger: false });
    await app.listen(0, '127.0.0.1');
  });

  afterAll(async () => {
    await app?.close();
  });

  const stored = async (path: string): Promise<Entry[]> => {
    await request(app.getHttpServer()).get(path);
    await new Promise((resolve) => setTimeout(resolve, 50));
    await app.get(CollectorService).flush();
    const all = await app.get<StorageInterface>(STORAGE).find({ limit: 200 });
    return all.filter((entry) => JSON.stringify(entry.payload).includes(path));
  };

  it("masks a cause object's credentials", async () => {
    const entries = await stored('/thrown/cause');
    const exception = entries.find((entry) => entry.type === 'exception') as ExceptionEntry;

    expect(JSON.stringify(entries)).not.toContain('hunter2');
    expect(exception.payload.cause?.message).toBe('{"userId":1,"password":"***REDACTED***"}');
  });

  it("masks a thrown object's credentials, in the exception and the request", async () => {
    const entries = await stored('/thrown/object');
    const exception = entries.find((entry) => entry.type === 'exception') as ExceptionEntry;
    const failed = entries.find((entry) => entry.type === 'request') as RequestEntry;

    expect(JSON.stringify(entries)).not.toContain('hunter3');
    expect(exception.payload.message).toBe('{"userId":1,"password":"***REDACTED***"}');
    expect(failed.payload.responseBody).toMatchObject({
      error: '{"userId":1,"password":"***REDACTED***"}',
    });
  });

  it('masks nested keys and leaves the rest readable', async () => {
    const entries = await stored('/thrown/nested');

    expect(JSON.stringify(entries)).not.toMatch(/hunter4|hunter5/);
    const exception = entries.find((entry) => entry.type === 'exception') as ExceptionEntry;
    expect(exception.payload.message).toContain('"name":"Ada"');
  });

  it("leaves an Error cause's message as it is", async () => {
    const entries = await stored('/thrown/error-cause');
    const exception = entries.find((entry) => entry.type === 'exception') as ExceptionEntry;

    expect(exception.payload.cause).toMatchObject({
      name: 'Error',
      message: 'the upstream refused',
    });
  });

  it('masks by the configured terms too', async () => {
    const entries = await stored('/thrown/configured');

    expect(JSON.stringify(entries)).not.toContain('hunter6');
    expect(JSON.stringify(entries)).toContain('\\"region\\":\\"eu\\"');
  });
});

describe('describeThrown without a configuration', () => {
  it('masks by the default terms', () => {
    expect(describeThrown({ id: 3, secret: 's' }).message).toBe(
      '{"id":3,"secret":"***REDACTED***"}',
    );
  });
});

describe('a thrown class instance, described', () => {
  class Rejection {
    constructor(
      readonly reason: string,
      readonly password: string,
    ) {}
  }

  class Session {
    toJSON(): Record<string, unknown> {
      return { user: 'ada', token: 'hunter8' };
    }
  }

  it('masks its own keys, as a plain object', () => {
    expect(describeThrown(new Rejection('locked', 'hunter9')).message).toBe(
      '{"reason":"locked","password":"***REDACTED***"}',
    );
  });

  it('masks what its toJSON returns', () => {
    expect(describeThrown(new Session()).message).toBe('{"user":"ada","token":"***REDACTED***"}');
  });

  it('still describes a cyclic value without throwing', () => {
    const cyclic: Record<string, unknown> = { password: 'hunter10' };
    cyclic.self = cyclic;

    const described = describeThrown(cyclic);
    expect(described.message).not.toContain('hunter10');
  });
});
