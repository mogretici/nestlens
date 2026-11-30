/**
 * Where query parameters are not recorded, a failed query keeps no value it
 * quotes — in any entry that carries its message, not only the query's.
 *
 * The query watcher takes the value out of the error it stores. The same
 * error reaches four other places: the exception the request ended in (its
 * message, its stack, a cause's), the failed request's `responseBody.error`,
 * the line Nest's ExceptionsHandler logs for it, and a GraphQL operation's
 * errors. Each kept the driver's message whole:
 *
 * ```text
 * Duplicate entry 'ada@example.com' for key 'nl_err_users.email'   mysql2, MySQL 8.4
 * invalid input syntax for type integer: "forty-two"              pg, Postgres 14 and 17
 * Key (email)=(ada@example.com) already exists.                   pg's `detail`
 * ```
 *
 * Those are the texts measured in query-values-real.spec.ts. A driver error
 * also carries `sql`, `sqlMessage` and `detail`. An exception entry copies its
 * name, message, stack and code and none of those — but Nest 11's
 * ExceptionsHandler logs the error as `util.inspect` prints it, fields and
 * all, so the log line held mysql2's `sql` with the value in it and pg's
 * `detail` (measured here).
 */
import { describe, it, expect, afterEach, vi } from 'vitest';
import 'reflect-metadata';
import { Controller, Get, INestApplication, Logger, LoggerService, Module } from '@nestjs/common';
import { NestFactory } from '@nestjs/core';
import { ExpressAdapter } from '@nestjs/platform-express';
import request from 'supertest';
import { QueryFailedError } from 'typeorm';
import { NestLensModule } from '../../nestlens.module';
import { NestLensConfig } from '../../nestlens.config';
import { CollectorService } from '../../core/collector.service';
import { STORAGE, StorageInterface } from '../../core/storage/storage.interface';
import { Entry } from '../../types';
import { nestMajor } from '../support/nest-major';
import { ORDINARY_LINES } from '../support/ordinary-lines';

const EMAIL = 'ada@example.com';
const WORD = 'forty-two';
const SECOND_LINE = 'ada-second@example.com';

/** What mysql2 throws for a duplicate: an Error carrying the driver's fields. */
const mysqlDuplicate = (): Error =>
  Object.assign(new Error(`Duplicate entry '${EMAIL}' for key 'nl_err_users.email'`), {
    code: 'ER_DUP_ENTRY',
    errno: 1062,
    sqlState: '23000',
    sqlMessage: `Duplicate entry '${EMAIL}' for key 'nl_err_users.email'`,
    sql: `INSERT INTO nl_err_users (email) VALUES ('${EMAIL}')`,
  });

/** What pg throws for a value of the wrong type. */
const pgWrongType = (): Error =>
  Object.assign(new Error(`invalid input syntax for type integer: "${WORD}"`), {
    code: '22P02',
    severity: 'ERROR',
  });

/** What pg throws for a duplicate: the value is in `detail`, not the message. */
const pgDuplicate = (): Error =>
  Object.assign(
    new Error('duplicate key value violates unique constraint "nl_err_users_email_key"'),
    {
      code: '23505',
      detail: `Key (email)=(${EMAIL}) already exists.`,
      constraint: 'nl_err_users_email_key',
    },
  );

/**
 * What Prisma throws for a call it refuses: the call itself, its argument
 * values among it, between the `Invalid … invocation` header and the line
 * that says what failed (the shape failed-query-error.spec.ts pins).
 */
const prismaValidation = (): Error =>
  Object.assign(
    new Error(
      [
        '',
        'Invalid `prisma.user.create()` invocation:',
        '',
        '{',
        '  data: {',
        `    email: "${EMAIL}",`,
        '    password: "hunter2-correct-horse",',
        '+   name: String',
        '  }',
        '}',
        '',
        'Argument `name` is missing.',
      ].join('\n'),
    ),
    { name: 'PrismaClientValidationError', clientVersion: '6.19.3' },
  );

/** mysql2's duplicate for a value holding a newline: what closes the value is on its second line. */
const mysqlMultilineDuplicate = (): Error =>
  Object.assign(new Error(`Duplicate entry 'line1\n${SECOND_LINE}' for key 'nl_err_users.email'`), {
    code: 'ER_DUP_ENTRY',
    errno: 1062,
    sqlMessage: `Duplicate entry 'line1\n${SECOND_LINE}' for key 'nl_err_users.email'`,
  });

/** pg's error for a NOT NULL violation: its detail quotes the row, its `where` a bound value. */
const pgNotNull = (): Error =>
  Object.assign(
    new Error('null value in column "name" of relation "users" violates not-null constraint'),
    {
      severity: 'ERROR',
      code: '23502',
      detail: `Failing row contains (7, null, ${EMAIL}).`,
      where: `unnamed portal parameter $1 = '${EMAIL}'`,
      internalQuery: `SELECT 1 WHERE email = '${EMAIL}'`,
      table: 'users',
    },
  );

/**
 * TypeORM's QueryFailedError, which carries the statement and its parameters
 * and copies the driver's fields onto itself.
 */
@Controller('orm')
class OrmController {
  @Get('mysql')
  mysql(): never {
    throw new QueryFailedError(
      `INSERT INTO users (email) VALUES ('${EMAIL}')`,
      [EMAIL, 42],
      mysqlDuplicate(),
    );
  }

  @Get('pg')
  pg(): never {
    throw new QueryFailedError(
      'INSERT INTO users (email, name) VALUES ($1, $2)',
      [EMAIL, null],
      pgNotNull(),
    );
  }

  @Get('cause')
  cause(): never {
    throw Object.assign(new Error('Sign-up failed'), {
      cause: new QueryFailedError(`SELECT '${EMAIL}'`, [EMAIL], pgNotNull()),
    });
  }

  @Get('object')
  object(): never {
    // An ORM error's fields copied into a plain object, as a wrapper might.
    throw {
      query: `SELECT * FROM users WHERE email = '${EMAIL}'`,
      parameters: [EMAIL],
      bindings: [EMAIL],
      sql: `UPDATE users SET email = '${EMAIL}'`,
      detail: `Key (email)=(${EMAIL}) already exists.`,
    };
  }
}

@Controller('users')
class UsersController {
  @Get('multiline')
  multiline(): never {
    throw mysqlMultilineDuplicate();
  }

  @Get('plain-object')
  plainObject(): never {
    // A pg error's fields copied into a plain object, the detail's value
    // straddling the 500 characters a thrown object's JSON is cut at.
    throw { note: 'x'.repeat(460), detail: `Key (email)=(${EMAIL}) already exists.` };
  }

  @Get('ordinary')
  ordinary(): never {
    const logger = new Logger('Flags');
    for (const line of ORDINARY_LINES) logger.log(line);
    throw new Error(ORDINARY_LINES.join('\n'));
  }

  @Get('mysql')
  mysql(): never {
    throw mysqlDuplicate();
  }

  @Get('pg')
  pg(): never {
    throw pgWrongType();
  }

  @Get('pg-duplicate')
  pgDuplicateRoute(): never {
    throw pgDuplicate();
  }

  @Get('prisma')
  prisma(): never {
    throw prismaValidation();
  }
}

/** An application logger, printing nothing: what NestLens records through it is what counts. */
const silentLogger = (): LoggerService => ({
  log: () => undefined,
  error: () => undefined,
  warn: () => undefined,
  debug: () => undefined,
  verbose: () => undefined,
  fatal: () => undefined,
});

describe('a failed query’s values, wherever its error is recorded', () => {
  vi.setConfig({ testTimeout: 30_000, hookTimeout: 30_000 });

  const savedEnv = process.env.NODE_ENV;
  let app: INestApplication | undefined;

  afterEach(async () => {
    await app?.close();
    app = undefined;
    process.env.NODE_ENV = savedEnv;
  });

  const start = async (environment: string, config: NestLensConfig = {}) => {
    process.env.NODE_ENV = environment;

    @Module({
      imports: [
        NestLensModule.forRoot({
          enabled: true,
          authorization: { allowedEnvironments: null },
          ...config,
        }),
      ],
      controllers: [UsersController, OrmController],
    })
    class UsersModule {}

    app = await NestFactory.create(UsersModule, new ExpressAdapter(), { logger: silentLogger() });
    await app.listen(0, '127.0.0.1');
    return app;
  };

  /** Everything stored after the routes failed and an operation reported the same errors. */
  const storedAfterFailures = async (): Promise<Entry[]> => {
    for (const path of ['/users/mysql', '/users/pg', '/users/pg-duplicate', '/users/prisma']) {
      await request(app!.getHttpServer()).get(path).expect(500);
    }
    const collector = app!.get(CollectorService);
    await collector.collectImmediate('graphql', {
      operationName: 'SignUp',
      operationType: 'mutation',
      query: 'mutation SignUp { signUp }',
      duration: 1,
      statusCode: 200,
      hasErrors: true,
      errors: [
        { message: mysqlDuplicate().message, path: ['signUp'] },
        { message: pgWrongType().message, path: ['signUp'] },
      ],
      errorCount: 2,
    } as never);
    await collector.collectImmediate('exception', {
      name: 'BadGatewayException',
      message: 'Bad Gateway',
      cause: {
        name: 'QueryFailedError',
        message: pgWrongType().message,
        stack: pgWrongType().stack,
      },
    });

    const storage = app!.get<StorageInterface>(STORAGE);
    await vi.waitFor(
      async () => {
        await collector.flush();
        expect(await storage.find({ type: 'request', limit: 100 })).toHaveLength(4);
      },
      { timeout: 10_000, interval: 20 },
    );
    return storage.find({ limit: 1000 });
  };

  it('keeps none where parameters are not recorded', async () => {
    await start('production');
    const entries = await storedAfterFailures();
    const types = new Set(entries.map(({ type }) => type));
    const stored = JSON.stringify(entries);

    expect([...types].sort()).toEqual(['exception', 'graphql', 'log', 'request']);
    expect(stored).not.toContain(EMAIL);
    expect(stored).not.toContain(WORD);
    expect(stored).not.toContain('hunter2');
    expect(stored).toContain('Argument `name` is missing.');
    // The names a reader looks the failure up by stay.
    expect(stored).toContain("for key 'nl_err_users.email'");
    expect(stored).toContain('invalid input syntax for type integer');
    expect(stored).toContain('***REDACTED***');
    // From NestJS 11 the ExceptionsHandler line prints mysql2's own fields
    // after the stack; its statement keeps its shape and loses its literal.
    // NestJS 9 and 10 print the stack alone.
    if (nestMajor >= 11) {
      expect(stored).toContain('INSERT INTO nl_err_users (email) VALUES (?)');
    }
  });

  /** Everything stored after one route failed, its request entry among it. */
  const storedAfter = async (path: string): Promise<Entry[]> => {
    await request(app!.getHttpServer()).get(path).expect(500);
    const collector = app!.get(CollectorService);
    const storage = app!.get<StorageInterface>(STORAGE);
    await vi.waitFor(
      async () => {
        await collector.flush();
        expect(await storage.find({ type: 'request', limit: 100 })).toHaveLength(1);
      },
      { timeout: 10_000, interval: 20 },
    );
    return storage.find({ limit: 1000 });
  };

  it('keeps none of a value whose closing text is on a later line', async () => {
    await start('production');
    const entries = await storedAfter('/users/multiline');
    const unquoted = "Duplicate entry '***REDACTED***' for key 'nl_err_users.email'";

    expect(JSON.stringify(entries)).not.toContain(SECOND_LINE);
    const exception = entries.find(({ type }) => type === 'exception')?.payload as
      { message: string; stack: string } | undefined;
    expect(exception?.message).toBe(unquoted);
    expect(exception?.stack).toContain(unquoted);
    const logged = entries.filter(({ type }) => type === 'log').map(({ payload }) => payload);
    expect(logged).toContainEqual(
      expect.objectContaining({ level: 'error', message: expect.stringContaining(unquoted) }),
    );
    const failed = entries.find(({ type }) => type === 'request')?.payload as
      { responseBody?: { error?: string } } | undefined;
    expect(failed?.responseBody?.error).toBe(unquoted);
  });

  it('keeps none of an ORM error’s statement, parameters or driver fields', async () => {
    await start('production');
    for (const path of ['/orm/mysql', '/orm/pg', '/orm/cause', '/orm/object']) {
      await request(app!.getHttpServer()).get(path).expect(500);
    }
    const collector = app!.get(CollectorService);
    const storage = app!.get<StorageInterface>(STORAGE);
    await vi.waitFor(
      async () => {
        await collector.flush();
        expect(await storage.find({ type: 'request', limit: 100 })).toHaveLength(4);
      },
      { timeout: 10_000, interval: 20 },
    );
    const stored = JSON.stringify(await storage.find({ limit: 1000 }));

    expect(stored).not.toContain(EMAIL);
    expect(stored).toContain("Duplicate entry '***REDACTED***' for key 'nl_err_users.email'");
    // The statement and its parameters reach storage through the
    // ExceptionsHandler line, which prints the error's fields from NestJS 11.
    if (nestMajor >= 11) {
      expect(stored).toContain('INSERT INTO users (email, name) VALUES ($1, $2)');
      expect(stored).toContain('parameters: ***REDACTED***');
    }
  });

  it('keeps none of a value a thrown object’s cut would split', async () => {
    await start('production');
    const entries = await storedAfter('/users/plain-object');
    const exception = entries.find(({ type }) => type === 'exception')?.payload as
      { message: string } | undefined;

    expect(exception?.message).toContain('Key (email)=(***');
    expect(JSON.stringify(entries)).not.toContain('ada@');
  });

  it('leaves an ordinary line as it was, logged or thrown', async () => {
    await start('production');
    const entries = await storedAfter('/users/ordinary');
    const thrown = ORDINARY_LINES.join('\n');

    const logged = entries
      .filter(({ type }) => type === 'log')
      .map(({ payload }) => (payload as { message: string }).message);
    expect(logged).toEqual(expect.arrayContaining([...ORDINARY_LINES]));
    const exception = entries.find(({ type }) => type === 'exception')?.payload as
      { message: string; stack: string } | undefined;
    expect(exception?.message).toBe(thrown);
    // Production keeps a stack's first ten lines.
    expect(exception?.stack?.split('\n')).toEqual(`Error: ${thrown}`.split('\n').slice(0, 10));
    const failed = entries.find(({ type }) => type === 'request')?.payload as
      { responseBody?: { error?: string } } | undefined;
    expect(failed?.responseBody?.error).toBe(thrown);
    expect(JSON.stringify(entries)).not.toContain('***REDACTED***');
  });

  it('keeps the values where parameters are recorded', async () => {
    await start('development');
    const stored = JSON.stringify(await storedAfterFailures());

    expect(stored).toContain(EMAIL);
    expect(stored).toContain(WORD);
    expect(stored).toContain('hunter2');
  });

  it('follows `captureParameters`, as the query watcher does', async () => {
    await start('production', { watchers: { query: { captureParameters: true } } });
    expect(JSON.stringify(await storedAfterFailures())).toContain(EMAIL);
  });
});
