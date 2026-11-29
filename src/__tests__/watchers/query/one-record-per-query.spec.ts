/**
 * Every TypeORM driver's way of reporting a query, read as executions.
 *
 * Each row is one driver family's report order from TypeORM 0.3.31 (and
 * 1.x's better-sqlite3), one or more executions, contiguous as the drivers
 * make them, and what must be recorded: one record per execution, a failure
 * never taken by another execution, and a failure as long as its slow report
 * said. The real-concurrency cases on better-sqlite3 are in
 * typeorm-one-entry-per-query.spec.ts.
 *
 * Following AAA (Arrange-Act-Assert).
 */
import { describe, it, expect } from 'vitest';
import { OneRecordPerQuery } from '../../../watchers/query/one-record-per-query';
import type { QueryData } from '../../../watchers/query/query.watcher';

type Step = 'slow' | 'error' | 'ok' | 'failed';
/** A report: kind, and optionally the parameter that tells executions apart. */
type Report = Step | [Step, unknown];

const SQL = 'INSERT INTO "users"("email") VALUES (?)';

const read = async (driver: string, turns: Report[][]): Promise<string[]> => {
  const recorded: QueryData[] = [];
  const pairing = new OneRecordPerQuery((data) => void recorded.push(data), driver);
  const runner = {};
  // A runner hands the logger and the broadcast the same parameters array.
  const arrays = new Map<unknown, unknown[]>();
  const parametersOf = (value: unknown): unknown[] => {
    if (!arrays.has(value)) arrays.set(value, [value]);
    return arrays.get(value) as unknown[];
  };

  for (const turn of turns) {
    for (const report of turn) {
      const [kind, parameter] = Array.isArray(report) ? report : [report, 'a@example.com'];
      const failed = kind === 'error' || kind === 'failed';
      const data: QueryData = {
        query: SQL,
        parameters: parametersOf(parameter),
        duration: kind === 'slow' ? 1500 : kind === 'ok' ? 40 : 0,
        source: 'typeorm',
        success: !failed,
        error: failed ? new Error('Duplicate entry') : undefined,
      };
      // The logger and the broadcast are handed the same query runner.
      if (kind === 'slow' || kind === 'error') pairing.logged(data, runner);
      else pairing.broadcast(data, runner);
    }
    await Promise.resolve();
    await Promise.resolve();
  }

  return recorded.map(
    (d) =>
      `${d.success === false ? 'failed' : 'ok'} ${d.duration}${d.parameters?.[0] === 'a@example.com' ? '' : ` ${String(d.parameters?.[0])}`}`,
  );
};

type Case = [name: string, driver: string, turns: Report[][], expected: string[]];

const CASES: Case[] = [
  // better-sqlite3, cockroachdb, sqljs: [slow] ok | error [failed]
  ['slow first: a fast success', 'better-sqlite3', [['ok']], ['ok 40']],
  ['slow first: a slow success', 'better-sqlite3', [['slow', 'ok']], ['ok 1500']],
  ['slow first: a failure on 0.3 (logged only)', 'better-sqlite3', [['error']], ['failed 0']],
  [
    'slow first: a failure on 1.x (logged, broadcast)',
    'better-sqlite3',
    [['error', 'failed']],
    ['failed 0'],
  ],
  [
    'slow first: two executions, the second failing',
    'better-sqlite3',
    [['ok', 'error']],
    ['ok 40', 'failed 0'],
  ],
  [
    'slow first: two executions, the first failing',
    'better-sqlite3',
    [['error', 'ok']],
    ['failed 0', 'ok 40'],
  ],
  [
    'slow first: a slow success then a failure',
    'better-sqlite3',
    [['slow', 'ok', 'error']],
    ['ok 1500', 'failed 0'],
  ],
  [
    'slow first: five identical successes',
    'better-sqlite3',
    [['ok', 'ok', 'ok', 'ok', 'ok']],
    Array(5).fill('ok 40'),
  ],
  [
    'slow first: same SQL, different parameters',
    'cockroachdb',
    [
      [
        ['ok', 1],
        ['error', 2],
      ],
    ],
    ['ok 40 1', 'failed 0 2'],
  ],
  ['slow first: a lone slow (no broadcast)', 'sqljs', [['slow']], ['ok 1500']],

  // mysql, mariadb, sqlite, nativescript: [slow] [ok] | [slow] error [failed]
  ['slow then error: a slow success', 'mysql', [['slow', 'ok']], ['ok 1500']],
  [
    'slow then error: a slow failure (every MySQL timeout)',
    'mysql',
    [['slow', 'error', 'failed']],
    ['failed 1500'],
  ],
  ['slow then error: a failure', 'mysql', [['error', 'failed']], ['failed 0']],
  [
    'slow then error: a slow failure, then a success',
    'sqlite',
    [['slow', 'error', 'failed', 'ok']],
    ['failed 1500', 'ok 40'],
  ],
  [
    'slow then error: a success, then a slow failure',
    'sqlite',
    [['ok', 'slow', 'error', 'failed']],
    ['ok 40', 'failed 1500'],
  ],
  ['nativescript: a slow success (no broadcast)', 'nativescript', [['slow']], ['ok 1500']],
  [
    'nativescript: a slow failure (no broadcast)',
    'nativescript',
    [['slow', 'error']],
    ['failed 1500'],
  ],

  // postgres, oracle, sap, mssql, spanner, the mobile drivers: ok [slow] | error [failed]
  // A broadcast-first driver hands the broadcast and logQuerySlow the same
  // time; the broadcast's is kept (here 40, to tell them apart).
  ['broadcast first: a slow success', 'postgres', [['ok', 'slow']], ['ok 40']],
  ['broadcast first: a failure', 'postgres', [['error', 'failed']], ['failed 0']],
  [
    'broadcast first: two successes, the first slow',
    'oracle',
    [['ok', 'slow', 'ok']],
    ['ok 40', 'ok 40'],
  ],
  [
    'broadcast first: a failure, then a slow success',
    'sap',
    [['error', 'failed', 'ok', 'slow']],
    ['failed 0', 'ok 40'],
  ],
  ['spanner updateDDL: a lone slow', 'spanner', [['slow']], ['ok 1500']],
  ['spanner updateDDL: a lone error', 'spanner', [['error']], ['failed 0']],
  // TypeORM's SQL Server bug: a failure broadcast as ok, its error logged later.
  [
    'mssql: a failure broadcast as ok, then logged after an await',
    'mssql',
    [['ok'], ['error', 'failed']],
    ['ok 40', 'failed 0'],
  ],

  // TypeORM 1.x (example/node_modules/typeorm 1.1.3).
  [
    'mssql 1.x: a slow failure (slow, error, failed in its catch)',
    'mssql',
    [['slow', 'error', 'failed']],
    ['failed 1500'],
  ],
  [
    'mssql 1.x: a slow success, then a slow failure',
    'mssql',
    [['ok', 'slow', 'slow', 'error', 'failed']],
    ['ok 40', 'failed 1500'],
  ],
  ['mysql 1.x: a slow failure', 'mysql', [['slow', 'error', 'failed']], ['failed 1500']],
  [
    'better-sqlite3 1.x: a slow success, then a failure',
    'better-sqlite3',
    [['slow', 'ok', 'error', 'failed']],
    ['ok 1500', 'failed 0'],
  ],
  ['spanner 1.x: a slow success', 'spanner', [['ok', 'slow']], ['ok 40']],
  // Expo awaits between the broadcast and logQuerySlow; with nothing between
  // them the slow report still joins its broadcast.
  ['expo: a slow success across its await', 'expo', [['ok'], ['slow']], ['ok 40']],

  // A slow report taken by the broadcast before it is not taken again.
  [
    'broadcast first: a slow success, then a fast one',
    'postgres',
    [['ok', 'slow', 'ok']],
    ['ok 40', 'ok 40'],
  ],
  [
    'unknown driver: a slow success, then a fast one',
    'some-new-driver',
    [['ok', 'slow', 'ok']],
    ['ok 40', 'ok 40'],
  ],

  // A driver this does not know: every shape is accepted.
  ['unknown driver: slow then ok', 'some-new-driver', [['slow', 'ok']], ['ok 1500']],
  ['unknown driver: ok then slow', 'some-new-driver', [['ok', 'slow']], ['ok 40']],
  [
    'unknown driver: a slow failure',
    'some-new-driver',
    [['slow', 'error', 'failed']],
    ['failed 1500'],
  ],
];

describe('one record per TypeORM query execution', () => {
  it.each(CASES)('%s', async (_name, driver, turns, expected) => {
    // Which record comes first is not part of the contract: a broadcast is
    // recorded at once, a logger report nothing takes at the next microtask.
    expect((await read(driver, turns)).sort()).toEqual([...expected].sort());
  });

  // The parameters are compared by reference: every runner hands the logger
  // and the broadcast the same array. Serialising them cost 66 ms for a 1 MB
  // Buffer and 668 ms for 10 MB, on every report.
  it('tells executions apart at a cost that does not grow with the parameters', () => {
    const pairing = new OneRecordPerQuery(() => undefined, 'better-sqlite3');
    const parameters = [Buffer.alloc(10 * 1024 * 1024, 1)];
    const runner = {};

    const started = performance.now();
    for (let i = 0; i < 100; i += 1) {
      pairing.broadcast(
        {
          query: 'INSERT INTO "files"("data") VALUES (?)',
          parameters,
          duration: 1,
          source: 'typeorm',
          success: true,
        },
        runner,
      );
    }
    const perReport = (performance.now() - started) / 100;

    expect(perReport).toBeLessThan(1);
  });
});
