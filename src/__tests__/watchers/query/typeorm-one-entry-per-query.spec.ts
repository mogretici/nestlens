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

    // TypeORM 1.x's catch block, in its order: the logger, then the broadcast.
    dataSource.logger.logQueryError(failure, 'INSERT INTO "x" VALUES (?)', ['a'], runner);
    for (const subscriber of dataSource.subscribers) {
      subscriber.afterQuery?.({
        query: 'INSERT INTO "x" VALUES (?)',
        parameters: ['a'],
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

  it('records a slow query once when the driver broadcasts it first, as Spanner does', async () => {
    const booted = await boot();
    moduleRef = booted.moduleRef;
    const { dataSource } = booted;
    const runner = dataSource.createQueryRunner();

    for (const subscriber of dataSource.subscribers) {
      subscriber.afterQuery?.({
        query: 'SELECT "spanner"',
        parameters: [],
        success: true,
        executionTime: 900,
        queryRunner: runner,
        connection: dataSource,
        manager: dataSource.manager,
      } as never);
    }
    dataSource.logger.logQuerySlow(900, 'SELECT "spanner"', [], runner);
    await runner.release();

    expect(await recorded(moduleRef, 'SELECT "spanner"')).toEqual([
      expect.objectContaining({ duration: 900, slow: true }),
    ]);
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

  describe('when a slow query fails, as TypeORM 0.3 reports it on MySQL and SQLite', () => {
    // MysqlQueryRunner and SqliteQueryRunner call logQuerySlow before they look
    // at the error, then logQueryError, then broadcast the failure — and on
    // MySQL maxQueryExecutionTime is also the timeout, so every timed-out query
    // is slow and failed. Each order is driven through the DataSource's own
    // logger and subscribers.
    const runOrder = async (
      steps: ('slow' | 'error' | 'broadcastFailed' | 'broadcastOk')[],
    ): Promise<QueryEntry['payload'][]> => {
      const booted = await boot();
      moduleRef = booted.moduleRef;
      const { dataSource } = booted;
      const runner = dataSource.createQueryRunner();
      const query = 'SELECT SLEEP(5) /* timed out */';
      const failure = new Error('Query inactivity timeout');
      const broadcast = (success: boolean): void => {
        for (const subscriber of dataSource.subscribers) {
          subscriber.afterQuery?.({
            query,
            parameters: [],
            success,
            error: success ? undefined : failure,
            executionTime: success ? 1500 : undefined,
            queryRunner: runner,
            connection: dataSource,
            manager: dataSource.manager,
          } as never);
        }
      };
      for (const step of steps) {
        if (step === 'slow') dataSource.logger.logQuerySlow(1500, query, [], runner);
        if (step === 'error') dataSource.logger.logQueryError(failure, query, [], runner);
        if (step === 'broadcastFailed') broadcast(false);
        if (step === 'broadcastOk') broadcast(true);
      }
      await runner.release();
      return recorded(moduleRef, 'SELECT SLEEP(5)');
    };

    it('records it once, as failed, when the failure is broadcast too', async () => {
      expect(await runOrder(['slow', 'error', 'broadcastFailed'])).toEqual([
        expect.objectContaining({ error: 'Query inactivity timeout' }),
      ]);
    });

    it('records it once, as failed and as long as it took, when nothing is broadcast', async () => {
      expect(await runOrder(['slow', 'error'])).toEqual([
        expect.objectContaining({ error: 'Query inactivity timeout', duration: 1500 }),
      ]);
    });

    it('records a slow success once whichever comes first', async () => {
      expect(await runOrder(['broadcastOk', 'slow'])).toHaveLength(1);
      await moduleRef?.close();
      moduleRef = undefined;
      expect(await runOrder(['slow', 'broadcastOk'])).toEqual([
        expect.objectContaining({ duration: 1500, slow: true }),
      ]);
    });
  });
});
