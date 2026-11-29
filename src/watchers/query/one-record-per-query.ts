import type { QueryData } from './query.watcher';
import type { QueryHandler } from './typeorm-subscriber';

const NO_RUNNER = Symbol('no query runner');

interface Pending {
  data: QueryData;
  superseded: boolean;
}

/**
 * Records a TypeORM query once, whichever of its reports arrive.
 *
 * A query reaches the watcher through the subscriber's `afterQuery`
 * broadcast, and some through the wrapped logger as well: `logQueryError` for
 * a failure and `logQuerySlow` past `maxQueryExecutionTime`. The drivers send
 * them back to back, in the same synchronous block, in different orders
 * (TypeORM 0.3.31):
 *
 * - better-sqlite3, MySQL and SQLite log a slow query, then broadcast it;
 *   PostgreSQL, Oracle, SAP, SQL Server, Spanner and the mobile drivers
 *   broadcast first and log after.
 * - MySQL and SQLite log a query as slow before they look at its error, so a
 *   slow failure — on MySQL every timeout, `maxQueryExecutionTime` being the
 *   timeout too — arrives as slow, then error, then a failed broadcast.
 * - TypeORM 1.x and the PostgreSQL and MySQL drivers log a failure, then
 *   broadcast it. TypeORM 0.3's better-sqlite3 driver broadcasts no failure,
 *   and Spanner's `updateDDL` broadcasts nothing, slow or failed.
 *
 * So a logger report is dropped if the same query runner has just broadcast
 * the same query, and otherwise waits one microtask. Every report waiting for
 * a query is dropped when it is broadcast — the broadcast is the record every
 * successful query has — and a failure from the logger replaces a slow report
 * waiting for the same query, taking its duration; a slow report after a
 * failure is dropped. What is left at the end of the microtask is recorded.
 * TypeORM broadcasts a failure without an execution time, so a failure's
 * duration is 0 unless a slow report said how long it ran.
 */
export class OneRecordPerQuery {
  private readonly pending = new Map<unknown, Map<string, Pending[]>>();
  private readonly broadcastThisTurn = new Map<unknown, Set<string>>();

  constructor(private readonly record: QueryHandler) {}

  /** From `logQueryError` or `logQuerySlow`. */
  readonly logged: QueryHandler = (data, queryRunner) => {
    const runner = queryRunner ?? NO_RUNNER;
    if (this.broadcastThisTurn.get(runner)?.has(data.query)) return;

    const forRunner = this.pending.get(runner) ?? new Map<string, Pending[]>();
    this.pending.set(runner, forRunner);
    const waiting = forRunner.get(data.query) ?? [];
    forRunner.set(data.query, waiting);

    const live = waiting.filter((mark) => !mark.superseded);
    let report = data;
    if (data.success === false) {
      for (const mark of live) {
        if (mark.data.success === false) continue;
        mark.superseded = true;
        report = { ...report, duration: Math.max(report.duration, mark.data.duration) };
      }
    } else if (live.some((mark) => mark.data.success === false)) {
      return;
    }

    const mark: Pending = { data: report, superseded: false };
    waiting.push(mark);

    queueMicrotask(() => {
      waiting.splice(waiting.indexOf(mark), 1);
      if (waiting.length === 0 && forRunner.get(data.query) === waiting) {
        forRunner.delete(data.query);
      }
      if (forRunner.size === 0 && this.pending.get(runner) === forRunner) {
        this.pending.delete(runner);
      }
      if (!mark.superseded) this.record(mark.data, queryRunner);
    });
  };

  /** From `afterQuery`. */
  readonly broadcast: QueryHandler = (data, queryRunner) => {
    const runner = queryRunner ?? NO_RUNNER;
    for (const mark of this.pending.get(runner)?.get(data.query) ?? []) {
      mark.superseded = true;
    }

    const seen = this.broadcastThisTurn.get(runner) ?? new Set<string>();
    if (seen.size === 0) {
      this.broadcastThisTurn.set(runner, seen);
      queueMicrotask(() => this.broadcastThisTurn.delete(runner));
    }
    seen.add(data.query);

    this.record(data, queryRunner);
  };
}
