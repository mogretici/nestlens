import type { TypeORMLoggerLike } from './types';
import type { QueryHandler } from './typeorm-subscriber';

/**
 * TypeORM Logger that reports failed and slow queries while delegating every
 * method to the user's pre-existing logger.
 *
 * Most drivers broadcast a query to `afterQuery` as well, and the watcher
 * pairs the two reports so a query is recorded once (`OneRecordPerQuery`).
 * What this catches on its own is what a driver does not broadcast: a failure
 * on TypeORM 0.3's better-sqlite3 driver, and Spanner's `updateDDL`, which
 * broadcasts neither a slow nor a failed DDL statement.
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
    this.handler(
      {
        query,
        parameters,
        duration: time,
        source: 'typeorm',
        connection: this.connectionName,
        success: true,
      },
      queryRunner,
    );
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
