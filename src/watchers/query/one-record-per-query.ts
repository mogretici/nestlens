import type { QueryData } from './query.watcher';
import type { QueryHandler } from './typeorm-subscriber';

/**
 * Records each TypeORM query execution once, from the reports it makes.
 *
 * An execution reports through the subscriber's `afterQuery` broadcast — a
 * success (`ok`) or a failure (`failed`) — and through the wrapped logger:
 * `slow` past `maxQueryExecutionTime`, `error` on a failure.
 *
 * Invariants this relies on, read from every `driver/* /*QueryRunner.js` of
 * TypeORM 0.3.31 and from 1.x's better-sqlite3 runner:
 *
 * 1. An execution's reports are made synchronously, one after another, so in
 *    the order reports arrive they are contiguous: nothing reports between
 *    two reports of one execution. (Not so for SQL Server, which broadcasts a
 *    failed query as `ok` and logs its `error` after an `await`; that is a
 *    TypeORM bug, and it is recorded as a success and a failure.)
 * 2. Each driver reports an execution in one of these shapes:
 *
 *    | family          | drivers                                               | success        | failure              |
 *    |-----------------|-------------------------------------------------------|----------------|----------------------|
 *    | slow first      | better-sqlite3, cockroachdb, sqljs                    | [slow] ok      | error [failed]       |
 *    | slow, then err  | mysql, mariadb, sqlite, nativescript                  | [slow] [ok]    | [slow] error [failed]|
 *    | broadcast first | postgres, oracle, sap, mssql, spanner, cordova,       | ok [slow]      | error [failed]       |
 *    |                 | react-native, expo, capacitor                         |                |                      |
 *
 *    `[x]` is optional. better-sqlite3 0.3 broadcasts no failure; nativescript
 *    broadcasts nothing; Spanner's `updateDDL` reports `slow` or `error` alone.
 * 3. One DataSource has one driver, so its reports follow one family.
 *
 * So reports are kept in arrival order until the microtask after the first
 * of them, then cut into runs of the same execution identity — query runner,
 * SQL and parameters — and each run is read as consecutive executions of its
 * family's shapes. A run is never cut by meaning, only by identity and order,
 * so two executions — even of the same SQL with the same parameters, which on
 * better-sqlite3 share one query runner — are each recorded: every `ok`,
 * `failed`, lone `error` and lone `slow` is one execution. A `slow` joins the
 * execution of the report it belongs to by the family's shape, which only
 * ever pairs it with its own execution's `ok`, `error` or `failed`, and its
 * time becomes that execution's duration where the broadcast has none —
 * TypeORM broadcasts a failure without one. An `error` joins the `failed`
 * right after it. Nothing else is absorbed, so no execution's failure can be
 * taken by another's report.
 */
type Kind = 'slow' | 'error' | 'ok' | 'failed';

interface Report {
  kind: Kind;
  data: QueryData;
  runner: unknown;
  identity: string;
}

type Family = 'slowFirst' | 'slowThenError' | 'broadcastFirst' | 'unknown';

const FAMILIES: Record<string, Family> = {
  'better-sqlite3': 'slowFirst',
  cockroachdb: 'slowFirst',
  sqljs: 'slowFirst',
  mysql: 'slowThenError',
  mariadb: 'slowThenError',
  'aurora-mysql': 'slowThenError',
  sqlite: 'slowThenError',
  nativescript: 'slowThenError',
  postgres: 'broadcastFirst',
  'aurora-postgres': 'broadcastFirst',
  oracle: 'broadcastFirst',
  sap: 'broadcastFirst',
  mssql: 'broadcastFirst',
  spanner: 'broadcastFirst',
  cordova: 'broadcastFirst',
  'react-native': 'broadcastFirst',
  expo: 'broadcastFirst',
  capacitor: 'broadcastFirst',
};

/** How much of the parameters tells two executions apart; past it they compare equal. */
const MAX_IDENTITY_PARAMETERS = 2_048;

const parametersKey = (parameters: unknown[] | undefined): string => {
  if (!parameters || parameters.length === 0) return '';
  try {
    const text = JSON.stringify(parameters, (_key, value: unknown) =>
      typeof value === 'bigint' ? `${value}n` : value,
    );
    return text.length > MAX_IDENTITY_PARAMETERS
      ? `${text.slice(0, MAX_IDENTITY_PARAMETERS)}…${text.length}`
      : text;
  } catch {
    return `unserializable:${parameters.length}`;
  }
};

export class OneRecordPerQuery {
  private readonly family: Family;
  private reports: Report[] = [];
  private readonly runnerIds = new WeakMap<object, number>();
  private nextRunnerId = 1;

  constructor(
    private readonly record: QueryHandler,
    driverType?: string,
  ) {
    this.family = (driverType && FAMILIES[driverType]) || 'unknown';
  }

  /** From `logQueryError` or `logQuerySlow`. */
  readonly logged: QueryHandler = (data, queryRunner) =>
    this.add(data.success === false ? 'error' : 'slow', data, queryRunner);

  /** From `afterQuery`. */
  readonly broadcast: QueryHandler = (data, queryRunner) =>
    this.add(data.success === false ? 'failed' : 'ok', data, queryRunner);

  private add(kind: Kind, data: QueryData, runner: unknown): void {
    if (this.reports.length === 0) queueMicrotask(() => this.flush());
    this.reports.push({
      kind,
      data,
      runner,
      identity: `${this.runnerId(runner)}\u0000${data.query}\u0000${parametersKey(data.parameters)}`,
    });
  }

  private runnerId(runner: unknown): number {
    if (!runner || (typeof runner !== 'object' && typeof runner !== 'function')) return 0;
    const known = this.runnerIds.get(runner);
    if (known !== undefined) return known;
    const id = this.nextRunnerId++;
    this.runnerIds.set(runner, id);
    return id;
  }

  private flush(): void {
    const reports = this.reports;
    this.reports = [];

    let start = 0;
    for (let end = 1; end <= reports.length; end += 1) {
      if (end < reports.length && reports[end].identity === reports[start].identity) continue;
      this.readRun(reports.slice(start, end));
      start = end;
    }
  }

  /** One run of one identity, read as consecutive executions. */
  private readRun(run: Report[]): void {
    const slowJoinsOk = this.family !== 'broadcastFirst';
    const okTakesSlowAfter = this.family === 'broadcastFirst' || this.family === 'unknown';
    const slowJoinsError = this.family === 'slowThenError' || this.family === 'unknown';
    const at = (i: number): Kind | undefined => run[i]?.kind;

    for (let i = 0; i < run.length;) {
      const report = run[i];

      if (report.kind === 'slow') {
        if (slowJoinsOk && at(i + 1) === 'ok') {
          this.emit(run[i + 1], report);
          i += 2;
        } else if (slowJoinsError && at(i + 1) === 'error') {
          const failed = at(i + 2) === 'failed' ? run[i + 2] : run[i + 1];
          this.emit(failed, report);
          i += at(i + 2) === 'failed' ? 3 : 2;
        } else {
          this.emit(report);
          i += 1;
        }
      } else if (report.kind === 'ok') {
        if (okTakesSlowAfter && at(i + 1) === 'slow') {
          this.emit(report, run[i + 1]);
          i += 2;
        } else {
          this.emit(report);
          i += 1;
        }
      } else if (report.kind === 'error') {
        if (at(i + 1) === 'failed') {
          this.emit(run[i + 1]);
          i += 2;
        } else {
          this.emit(report);
          i += 1;
        }
      } else {
        this.emit(report);
        i += 1;
      }
    }
  }

  /** Records an execution, timed by its slow report where that says more. */
  private emit(report: Report, slow?: Report): void {
    const duration = Math.max(report.data.duration, slow?.data.duration ?? 0);
    this.record({ ...report.data, duration }, report.runner);
  }
}
