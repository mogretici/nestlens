/**
 * One entry per query, and a failed one says it failed.
 *
 * The watcher listens twice on a TypeORM DataSource: a subscriber's
 * `afterQuery`, and a wrapped logger for what a driver does not broadcast.
 * Both recorded, and the entry had no field for an outcome, so:
 *
 * - TypeORM 1.x calls `logQueryError` and then broadcasts `afterQuery` with
 *   `success: false` — the example's duplicate-email INSERT was recorded twice,
 *   both times as a successful 0 ms query.
 * - TypeORM 0.3.x on better-sqlite3 calls only `logQueryError` — one entry,
 *   still shown as a success.
 * - With `maxQueryExecutionTime` set, a slow query reached both `logQuerySlow`
 *   and `afterQuery`, and was recorded twice.
 *
 * This runs the TypeORM the repository tests against (0.3.x) on better-sqlite3,
 * and drives the 1.x order of calls through the same DataSource's own logger
 * and broadcaster hooks.
 *
 * Following AAA (Arrange-Act-Assert).
 */
import { describe, it, expect, afterEach } from 'vitest';
import { Module } from '@nestjs/common';
import { Test, TestingModule } from '@nestjs/testing';
import { InjectDataSource, TypeOrmModule } from '@nestjs/typeorm';
import { Column, DataSource, Entity, PrimaryGeneratedColumn } from 'typeorm';
import { NestLensModule } from '../../../nestlens.module';
import { STORAGE } from '../../../core/storage';
import { CollectorService } from '../../../core/collector.service';
import type { QueryEntry } from '../../../types';

@Entity()
class Account {
  @PrimaryGeneratedColumn()
  id!: number;

  @Column({ unique: true })
  email!: string;
}

const boot = async (
  maxQueryExecutionTime?: number,
): Promise<{ moduleRef: TestingModule; dataSource: DataSource }> => {
  @Module({
    imports: [
      NestLensModule.forRoot({ enabled: true, watchers: { query: { slowThreshold: 5 } } }),
      TypeOrmModule.forRoot({
        type: 'better-sqlite3',
        database: ':memory:',
        entities: [Account],
        synchronize: true,
        maxQueryExecutionTime,
      }),
    ],
  })
  class AppModule {
    constructor(@InjectDataSource() readonly dataSource: DataSource) {}
  }

  const moduleRef = await Test.createTestingModule({ imports: [AppModule] }).compile();
  await moduleRef.init();
  return { moduleRef, dataSource: moduleRef.get(AppModule).dataSource };
};

const recorded = async (
  moduleRef: TestingModule,
  text: string,
): Promise<QueryEntry['payload'][]> => {
  await new Promise((resolve) => setTimeout(resolve, 10));
  await (moduleRef.get(CollectorService) as unknown as { flush: () => Promise<void> }).flush();
  const storage = moduleRef.get(STORAGE) as {
    find: (filter: { type: string; limit: number }) => Promise<QueryEntry[]>;
  };
  const entries = await storage.find({ type: 'query', limit: 1000 });
  return entries.map((entry) => entry.payload).filter((payload) => payload.query.includes(text));
};

let moduleRef: TestingModule | undefined;

afterEach(async () => {
  await moduleRef?.close();
  moduleRef = undefined;
});

describe('TypeORM queries', () => {
  it('records a query that failed once, with its error', async () => {
    const booted = await boot();
    moduleRef = booted.moduleRef;
    const accounts = booted.dataSource.getRepository(Account);
    await accounts.insert({ email: 'taken@example.com' });

    await expect(accounts.insert({ email: 'taken@example.com' })).rejects.toThrow();

    const inserts = (await recorded(moduleRef, 'INSERT INTO "account"')).filter((p) =>
      p.parameters?.includes('taken@example.com'),
    );
    expect(inserts).toHaveLength(2);
    expect(inserts.filter((p) => p.error === undefined)).toHaveLength(1);
    expect(inserts.filter((p) => p.error !== undefined)).toEqual([
      expect.objectContaining({ error: expect.stringContaining('UNIQUE constraint failed') }),
    ]);
  });

  it('records a failure once when the driver both logs and broadcasts it, as TypeORM 1.x does', async () => {
    const booted = await boot();
    moduleRef = booted.moduleRef;
    const { dataSource } = booted;
    const runner = dataSource.createQueryRunner();
    const failure = new Error('SQLITE_CONSTRAINT: UNIQUE constraint failed: account.email');
    // One array, as a runner hands both the logger and the broadcast.
    const parameters = ['a'];

    // TypeORM 1.x's catch block, in its order: the logger, then the broadcast.
    dataSource.logger.logQueryError(failure, 'INSERT INTO "x" VALUES (?)', parameters, runner);
    for (const subscriber of dataSource.subscribers) {
      subscriber.afterQuery?.({
        query: 'INSERT INTO "x" VALUES (?)',
        parameters,
        success: false,
        error: failure,
        queryRunner: runner,
        connection: dataSource,
        manager: dataSource.manager,
      } as never);
    }
    await runner.release();

    expect(await recorded(moduleRef, 'INSERT INTO "x"')).toEqual([
      expect.objectContaining({ error: failure.message }),
    ]);
  });

  it('records a slow query once when maxQueryExecutionTime is set', async () => {
    const booted = await boot(1);
    moduleRef = booted.moduleRef;

    await booted.dataSource.query(
      `WITH RECURSIVE n(i) AS (SELECT 1 UNION ALL SELECT i + 1 FROM n WHERE i < 400000)
       SELECT COUNT(*) AS slowcount FROM n`,
    );

    const slow = await recorded(moduleRef, 'slowcount');
    expect(slow).toHaveLength(1);
    expect(slow[0].slow).toBe(true);
    expect(slow[0].error).toBeUndefined();
  });

  it('records a slow statement nothing broadcasts, as Spanner’s updateDDL', async () => {
    const booted = await boot();
    moduleRef = booted.moduleRef;
    const runner = booted.dataSource.createQueryRunner();

    booted.dataSource.logger.logQuerySlow(1200, 'ALTER TABLE "ddl" ADD x INT64', [], runner);
    await runner.release();

    expect(await recorded(moduleRef, 'ALTER TABLE "ddl"')).toEqual([
      expect.objectContaining({ duration: 1200, slow: true }),
    ]);
  });

  // better-sqlite3 has one query runner for every query, broadcasts no
  // failure, and awaits the statement before running it, so concurrent runs
  // of the same SQL report within one microtask drain. A pairing keyed on the
  // runner and the SQL alone let one execution absorb another's failure.
  describe('run concurrently on better-sqlite3', () => {
    const INSERT = 'INSERT INTO "account"("email") VALUES (?)';

    const outcomes = async (
      run: (dataSource: DataSource) => Promise<unknown>,
      text: string,
    ): Promise<string[]> => {
      const booted = await boot();
      moduleRef = booted.moduleRef;
      await booted.dataSource.query(INSERT, ['taken@example.com']);
      await run(booted.dataSource);
      return (await recorded(moduleRef, text))
        .map((p) =>
          p.error === undefined
            ? `ok ${String(p.parameters?.[0])}`
            : `failed ${String(p.parameters?.[0])}`,
        )
        .sort();
    };

    it.each([
      ['failing second', ['new@example.com', 'taken@example.com']],
      ['failing first', ['taken@example.com', 'new@example.com']],
    ])('records both of two statements, one failing (%s)', async (_order, emails) => {
      const seen = await outcomes(
        (ds) => Promise.allSettled(emails.map((email) => ds.query(INSERT, [email]))),
        'INSERT INTO "account"',
      );

      expect(seen).toEqual([
        'failed taken@example.com',
        'ok new@example.com',
        'ok taken@example.com',
      ]);
    });

    it('records the same statement with the same parameters twice when it ran twice, one failing', async () => {
      const seen = await outcomes(
        (ds) =>
          Promise.allSettled([
            ds.query(INSERT, ['twice@example.com']),
            ds.query(INSERT, ['twice@example.com']),
          ]),
        'INSERT INTO "account"',
      );

      expect(seen).toEqual([
        'failed twice@example.com',
        'ok taken@example.com',
        'ok twice@example.com',
      ]);
    });

    it('records every one of N identical concurrent successes', async () => {
      const seen = await outcomes(
        (ds) => Promise.all(Array.from({ length: 5 }, () => ds.query('SELECT ? AS "same"', [1]))),
        'AS "same"',
      );

      expect(seen).toEqual(['ok 1', 'ok 1', 'ok 1', 'ok 1', 'ok 1']);
    });
  });
});
