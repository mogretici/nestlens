import type { QueryData } from './query.watcher';
import type { QueryHandler } from './typeorm-subscriber';

const NO_RUNNER = Symbol('no query runner');

/**
 * Records a failed TypeORM query once, whichever way it is reported.
 *
 * A failure reaches the watcher through the wrapped logger's `logQueryError`,
 * and on most drivers also through the subscriber's `afterQuery` with
 * `success: false` — TypeORM calls the two back to back, logger first, in the
 * same synchronous catch block (TypeORM 1.x on better-sqlite3, and the
 * PostgreSQL and MySQL drivers of 0.3). TypeORM 0.3's better-sqlite3 driver
 * calls only the logger. So a logged failure waits one microtask: a broadcast
 * of the same query from the same query runner in that time replaces it, and
 * it is recorded on its own only when none comes. The broadcast is the one
 * kept, as it is the record every successful query has; for a failure,
 * TypeORM 1.x broadcasts no execution time, so the entry's duration is 0, as
 * the logger's would be.
 */
export class OneRecordPerFailure {
  private readonly pending = new Map<unknown, Map<string, { superseded: boolean }>>();

  constructor(private readonly record: QueryHandler) {}

  /** From `logQueryError`. */
  readonly logged: QueryHandler = (data, queryRunner) => {
    const runner = queryRunner ?? NO_RUNNER;
    const forRunner = this.pending.get(runner) ?? new Map<string, { superseded: boolean }>();
    const mark = { superseded: false };
    forRunner.set(data.query, mark);
    this.pending.set(runner, forRunner);

    queueMicrotask(() => {
      if (forRunner.get(data.query) === mark) forRunner.delete(data.query);
      if (forRunner.size === 0) this.pending.delete(runner);
      if (!mark.superseded) this.record(data);
    });
  };

  /** From `afterQuery`. */
  readonly broadcast: QueryHandler = (data: QueryData, queryRunner) => {
    if (data.success === false) {
      const mark = this.pending.get(queryRunner ?? NO_RUNNER)?.get(data.query);
      if (mark) mark.superseded = true;
    }
    this.record(data);
  };
}
