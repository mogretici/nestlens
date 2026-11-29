import type { TypeORMLoggerLike } from './types';
import type { QueryHandler } from './typeorm-subscriber';

/**
 * TypeORM Logger that reports query errors while delegating every method to
 * the user's pre-existing logger. A safety net for drivers that do not
 * broadcast a failure to `afterQuery` — TypeORM 0.3's better-sqlite3 driver
 * broadcasts none — so it hands the failure on with the query runner, and the
 * watcher records it only if no broadcast of the same failure follows.
 *
 * A slow query is not recorded here. `logQuerySlow` is called only on success,
 * and every driver broadcasts a success to `afterQuery` right after it, with
 * the same execution time; recording both put a slow query on the page twice.
 */
export class NestLensTypeOrmLogger implements TypeORMLoggerLike {
  constructor(
    private readonly handler: QueryHandler,
    private readonly connectionName: string,
    private readonly delegate?: TypeORMLoggerLike,
  ) {}

  logQuery(query: string, parameters?: unknown[], queryRunner?: unknown): void {
    this.delegate?.logQuery?.(query, parameters, queryRunner);
  }

  logQuerySlow(time: number, query: string, parameters?: unknown[], queryRunner?: unknown): void {
    this.delegate?.logQuerySlow?.(time, query, parameters, queryRunner);
  }

  logQueryError(
    error: string | Error,
    query: string,
    parameters?: unknown[],
    queryRunner?: unknown,
  ): void {
    this.handler(
      {
        query,
        parameters,
        duration: 0,
        source: 'typeorm',
        connection: this.connectionName,
        success: false,
        error,
      },
      queryRunner,
    );
    this.delegate?.logQueryError?.(error, query, parameters, queryRunner);
  }

  logSchemaBuild(message: string, queryRunner?: unknown): void {
    this.delegate?.logSchemaBuild?.(message, queryRunner);
  }

  logMigration(message: string, queryRunner?: unknown): void {
    this.delegate?.logMigration?.(message, queryRunner);
  }

  log(level: 'log' | 'info' | 'warn', message: unknown, queryRunner?: unknown): void {
    this.delegate?.log?.(level, message, queryRunner);
  }
}
