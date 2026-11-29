import type { QueryHandler } from './typeorm-subscriber';

const NO_RUNNER = Symbol('no query runner');

/**
 * Records a TypeORM query once, whichever of its two reports arrive.
 *
 * A query reaches the watcher through the subscriber's `afterQuery`
 * broadcast, and some through the wrapped logger as well: `logQueryError` for
 * a failure and `logQuerySlow` past `maxQueryExecutionTime`. Where a driver
 * sends both, it sends them back to back in the same synchronous block, in
 * either order — TypeORM 1.x and the PostgreSQL and MySQL drivers log a
 * failure and then broadcast it, every driver but Spanner logs a slow query
 * and then broadcasts it, and Spanner broadcasts first and logs after. Some
 * send only the logger's: TypeORM 0.3's better-sqlite3 driver broadcasts no
 * failure, and Spanner's `updateDDL` broadcasts nothing, slow or failed.
 *
 * So a report from the logger is dropped if the same query runner has just
 * broadcast the same query, and otherwise waits one microtask, dropped if the
 * broadcast follows in that time; only alone is it recorded. The broadcast is
 * the one kept, as it is the record every successful query has. For a
 * failure TypeORM broadcasts no execution time, so its duration is 0, as the
 * logger's would be.
 */
export class OneRecordPerQuery {
  private readonly pending = new Map<unknown, Map<string, { superseded: boolean }>>();
  private readonly broadcastThisTurn = new Map<unknown, Set<string>>();

  constructor(private readonly record: QueryHandler) {}

  /** From `logQueryError` or `logQuerySlow`. */
  readonly logged: QueryHandler = (data, queryRunner) => {
    const runner = queryRunner ?? NO_RUNNER;
    if (this.broadcastThisTurn.get(runner)?.has(data.query)) return;

    const forRunner = this.pending.get(runner) ?? new Map<string, { superseded: boolean }>();
    const mark = { superseded: false };
    forRunner.set(data.query, mark);
    this.pending.set(runner, forRunner);

    queueMicrotask(() => {
      if (forRunner.get(data.query) === mark) forRunner.delete(data.query);
      if (forRunner.size === 0 && this.pending.get(runner) === forRunner) {
        this.pending.delete(runner);
      }
      if (!mark.superseded) this.record(data, queryRunner);
    });
  };

  /** From `afterQuery`. */
  readonly broadcast: QueryHandler = (data, queryRunner) => {
    const runner = queryRunner ?? NO_RUNNER;
    const mark = this.pending.get(runner)?.get(data.query);
    if (mark) mark.superseded = true;

    const seen = this.broadcastThisTurn.get(runner) ?? new Set<string>();
    if (seen.size === 0) {
      this.broadcastThisTurn.set(runner, seen);
      queueMicrotask(() => this.broadcastThisTurn.delete(runner));
    }
    seen.add(data.query);

    this.record(data, queryRunner);
  };
}
