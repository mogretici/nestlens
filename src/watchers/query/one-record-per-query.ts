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
 * So reports are read in arrival order. A broadcast is an execution and is
 * recorded at once; it takes with it the logger report right before it when
 * that is of the same execution identity — query runner, SQL and parameters —
 * and the family's shape says it belongs (a `slow` before `ok`; an `error`,
 * and a `slow` before that, before `failed`), and in the broadcast-first
 * family the `slow` right after it. A logger report nothing takes is recorded
 * at the next microtask, on its own — an `error` that came right after a
 * `slow` of the same identity, where the family logs slow before the error
 * check, as one failed execution with the slow report's time. Nothing else is
 * absorbed, so two executions — even of the same SQL with the same
 * parameters, which on better-sqlite3 share one query runner — are each
 * recorded, and one never takes another's failure. A failure's duration is
 * its slow report's where there is one: TypeORM broadcasts a failure without
 * an execution time.
 */
type Kind = 'slow' | 'error' | 'ok' | 'failed';

interface Mark {
  kind: Kind;
  data: QueryData;
  runner: unknown;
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
  /** Logger reports not yet taken, recorded at the next microtask. */
  private pending: Mark[] = [];
  /** The report that arrived last, of any identity. */
  private previous?: Mark;
  /** In the broadcast-first family: the `ok` whose `slow` may come next. */
  private armed?: Mark;
  private readonly runnerIds = new WeakMap<object, number>();
  private nextRunnerId = 1;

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
      return;
    }

    // Slow before the error check: the error takes the slow right before it.
    if (
      mark.kind === 'error' &&
      this.slowJoinsError &&
      previous?.kind === 'slow' &&
      !previous.taken &&
      previous.identity === mark.identity
    ) {
      previous.taken = true;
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
      mark.duration = Math.max(mark.duration, previous.duration);
    }
    if (sameExecution && mark.kind === 'failed' && previous.kind === 'error') {
      previous.taken = true;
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

  private get slowJoinsError(): boolean {
    return this.family === 'slowThenError' || this.family === 'unknown';
  }

  private mark(kind: Kind, data: QueryData, runner: unknown): Mark {
    return {
      kind,
      data,
      runner,
      duration: data.duration,
      taken: false,
      identity: `${this.runnerId(runner)}\u0000${data.query}\u0000${parametersKey(data.parameters)}`,
    };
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
    const pending = this.pending;
    this.pending = [];
    for (const mark of pending) {
      if (!mark.taken) this.emit(mark);
    }
  }

  private emit(mark: Mark): void {
    mark.taken = true;
    this.record({ ...mark.data, duration: mark.duration }, mark.runner);
  }
}
