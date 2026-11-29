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
 * TypeORM 0.3.31 and 1.1.3:
 *
 * 1. An execution's reports are made one after another, so in the order
 *    reports arrive they are adjacent. Exceptions, where an `await` falls
 *    between two reports and another execution's can come in between:
 *    - Expo awaits between its `ok` and its `slow`; the slow report still
 *      joins its broadcast when nothing came between, else it is recorded as
 *      one more success.
 *    - SQL Server 0.3 broadcasts a failed query as `ok` and logs its `error`
 *      after an `await` (a TypeORM bug): recorded as a success and a failure.
 *    - SAP 0.3, for an INSERT whose `CURRENT_IDENTITY_VALUE()` follow-up
 *      fails: `ok` [`slow`], then after an `await` `error` and `failed` for
 *      the original SQL — likewise recorded as a success and a failure.
 * 2. Each driver reports an execution in one of these shapes:
 *
 *    | family          | drivers                                               | success        | failure              |
 *    |-----------------|-------------------------------------------------------|----------------|----------------------|
 *    | slow first      | better-sqlite3, cockroachdb, sqljs                    | [slow] ok      | error [failed]       |
 *    | slow, then err  | mysql, mariadb, sqlite, nativescript                  | [slow] [ok]    | [slow] error [failed]|
 *    | broadcast first | postgres, oracle, sap, mssql, spanner, cordova,       | ok [slow]      | [slow] error [failed]|
 *    |                 | react-native, expo, capacitor                         |                |                      |
 *
 *    `[x]` is optional. better-sqlite3 0.3 broadcasts no failure; nativescript
 *    broadcasts nothing; Spanner's `updateDDL` reports `slow` or `error`
 *    alone. A slow failure — `slow` before `error` — is MySQL's and SQLite's
 *    in both versions, nativescript's, and 1.x SQL Server's.
 * 3. One DataSource has one driver, so its reports follow one family.
 * 4. Every runner hands the logger and the broadcast the same `parameters`
 *    array, and the subscriber is given it as `event.parameters`.
 *
 * Reports are read in arrival order, an execution being known by its query
 * runner, its `parameters` array (by reference) and its SQL. A broadcast is an
 * execution and is recorded at once; it takes the logger report right before
 * it when that is of the same execution and the family's shape says it
 * belongs (a `slow` before `ok`; an `error` before `failed`), and in the
 * broadcast-first family the `slow` right after it. An `error` takes an
 * untaken `slow` of the same execution right before it, carrying its time. A
 * logger report nothing takes is recorded at the next microtask, on its own.
 * Nothing else is absorbed, so two executions — even of the same SQL with the
 * same parameters, which on better-sqlite3 share one query runner — are each
 * recorded, and one never takes another's failure. A failure's duration is
 * its slow report's where there is one: TypeORM broadcasts a failure without
 * an execution time. A mark lets go of its payload once it is recorded or
 * taken; only its identity is kept for the next report to compare with.
 */
type Kind = 'slow' | 'error' | 'ok' | 'failed';

interface Mark {
  kind: Kind;
  /** Dropped once the mark is recorded or taken, so a large payload is not held. */
  data?: QueryData;
  runner?: unknown;
  identity: string;
  /** The execution's time: the report's, or its slow report's where longer. */
  duration: number;
  /** Recorded, or taken into another report of the same execution. */
  taken: boolean;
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

export class OneRecordPerQuery {
  private readonly family: Family;
  /** Logger reports not yet taken, recorded at the next microtask. */
  private pending: Mark[] = [];
  /** The report that arrived last, of any identity. */
  private previous?: Mark;
  /** In the broadcast-first family: the `ok` whose `slow` may come next. */
  private armed?: Mark;
  private readonly ids = new WeakMap<object, number>();
  private nextId = 1;

  constructor(
    private readonly record: QueryHandler,
    driverType?: string,
  ) {
    this.family = (driverType && FAMILIES[driverType]) || 'unknown';
  }

  /** From `logQueryError` or `logQuerySlow`. */
  readonly logged: QueryHandler = (data, queryRunner) => {
    const mark = this.mark(data.success === false ? 'error' : 'slow', data, queryRunner);
    const previous = this.previous;
    const armed = this.armed;
    this.previous = mark;
    this.armed = undefined;

    // Broadcast first: the slow report of the `ok` right before it.
    if (mark.kind === 'slow' && armed && armed === previous && armed.identity === mark.identity) {
      mark.taken = true;
      mark.data = undefined;
      return;
    }

    // Slow before the error check: the error takes the slow right before it.
    if (
      mark.kind === 'error' &&
      previous?.kind === 'slow' &&
      !previous.taken &&
      previous.identity === mark.identity
    ) {
      previous.taken = true;
      previous.data = undefined;
      mark.duration = Math.max(mark.duration, previous.duration);
    }

    if (this.pending.length === 0) queueMicrotask(() => this.flush());
    this.pending.push(mark);
  };

  /** From `afterQuery`. */
  readonly broadcast: QueryHandler = (data, queryRunner) => {
    const mark = this.mark(data.success === false ? 'failed' : 'ok', data, queryRunner);
    const previous = this.previous;
    this.previous = mark;
    this.armed = undefined;

    const sameExecution =
      previous !== undefined && !previous.taken && previous.identity === mark.identity;
    if (sameExecution && mark.kind === 'ok' && previous.kind === 'slow' && this.slowJoinsOk) {
      previous.taken = true;
      previous.data = undefined;
      mark.duration = Math.max(mark.duration, previous.duration);
    }
    if (sameExecution && mark.kind === 'failed' && previous.kind === 'error') {
      previous.taken = true;
      previous.data = undefined;
      mark.duration = Math.max(mark.duration, previous.duration);
    }
    if (mark.kind === 'ok' && this.okTakesSlowAfter) this.armed = mark;

    this.emit(mark);
  };

  private get slowJoinsOk(): boolean {
    return this.family !== 'broadcastFirst';
  }

  private get okTakesSlowAfter(): boolean {
    return this.family === 'broadcastFirst' || this.family === 'unknown';
  }

  private mark(kind: Kind, data: QueryData, runner: unknown): Mark {
    return {
      kind,
      data,
      runner,
      duration: data.duration,
      taken: false,
      identity: `${this.idOf(runner)}\u0000${this.idOf(data.parameters)}\u0000${data.query}`,
    };
  }

  /**
   * A number for an object, the same for the same object: the query runner,
   * and the parameters array. Every runner of 0.3.31 and 1.x hands the logger
   * and the broadcast the very same `parameters` array (and the subscriber is
   * given it as `event.parameters`), so comparing it by reference tells
   * executions apart without reading it — serialising a 10 MB Buffer took
   * 668 ms on every report.
   */
  private idOf(value: unknown): number {
    if (!value || (typeof value !== 'object' && typeof value !== 'function')) return 0;
    const known = this.ids.get(value);
    if (known !== undefined) return known;
    const id = this.nextId++;
    this.ids.set(value, id);
    return id;
  }

  private flush(): void {
    const pending = this.pending;
    this.pending = [];
    for (const mark of pending) {
      if (!mark.taken) this.emit(mark);
    }
  }

  /** Records a mark and lets go of its payload: only its identity is kept. */
  private emit(mark: Mark): void {
    const { data, runner } = mark;
    mark.taken = true;
    mark.data = undefined;
    mark.runner = undefined;
    if (data) this.record({ ...data, duration: mark.duration }, runner);
  }
}
