import { Inject, Injectable, Optional } from '@nestjs/common';
import { DataMaskerService } from '../../../core/data-masker.service';
import { InternalLogger } from '../../../core/internal-logger';
import { NESTLENS_CONFIG, NestLensConfig, QueryExplainConfig } from '../../../nestlens.config';
import { EnvironmentGate, environmentGate } from '../../../core/environment-gate';
import { Entry } from '../../../types';
import { resolveWatcherConfig } from '../../watcher-config';
import { ExplainDialect, Placeholders, explainableStatement } from './explainable-statement';

/** How long the database is given to plan a statement, in milliseconds. */
export const EXPLAIN_TIMEOUT_MS = 5000;

/** How much of a plan is returned, in characters. */
export const MAX_PLAN_LENGTH = 100_000;

/** How much of a database's refusal is returned, in characters. */
const MAX_ERROR_LENGTH = 500;

/** Postgres 16 is the first with `EXPLAIN (GENERIC_PLAN)`. */
const GENERIC_PLAN_SINCE = 160000;

/** A connection's query runner, as TypeORM's is. */
export interface ExplainQueryRunner {
  connect?(): Promise<unknown>;
  query(sql: string, parameters?: unknown[]): Promise<unknown>;
  release(): Promise<void> | void;
}

/** A TypeORM DataSource, as much of one as a plan needs. */
export interface ExplainDataSource {
  options?: { type?: string };
  query(sql: string, parameters?: unknown[]): Promise<unknown>;
  createQueryRunner(): ExplainQueryRunner;
}

interface PrismaRaw {
  $queryRawUnsafe(sql: string, ...values: unknown[]): Promise<unknown>;
  $executeRawUnsafe?(sql: string, ...values: unknown[]): Promise<unknown>;
}

/** A Prisma client, as much of one as a plan needs. */
export interface ExplainPrismaClient extends PrismaRaw {
  $transaction?(
    work: (tx: PrismaRaw) => Promise<unknown>,
    options?: { maxWait?: number; timeout?: number },
  ): Promise<unknown>;
  _engineConfig?: { activeProvider?: string };
}

/** Why a plan was not asked for. */
export type ExplainRefusal =
  | 'not-a-query'
  | 'masked-query'
  | 'not-select'
  | 'writes'
  | 'several-statements'
  | 'line-comment'
  | 'executable-comment'
  | 'backslash-in-quotes'
  | 'unterminated'
  | 'mixed-placeholders'
  | 'unknown-connection'
  | 'several-prisma-clients'
  | 'unsupported-database'
  | 'parameters-mismatch'
  | 'unreadable-parameters'
  | 'masked-parameters'
  | 'missing-parameters';

/** What `explain` answers with. */
export interface ExplainResult {
  entryId?: number;
  database: 'postgres' | 'mysql' | 'mariadb' | 'sqlite';
  /** What was planned: the recorded statement without its comments. */
  statement: string;
  /** `json` for Postgres and MySQL, `text` — the sqlite3 shell's tree — for SQLite. */
  format: 'json' | 'text';
  plan: string;
  /** Planned without the recorded values, with Postgres's `GENERIC_PLAN`. */
  generic: boolean;
  /** The plan was longer than {@link MAX_PLAN_LENGTH} and is cut there. */
  truncated: boolean;
  note?: string;
}

/**
 * A plan not given. `disabled`: explaining is off. `refused`: this entry will
 * not be planned, for `reason`. `failed`: the database did not answer with one.
 */
export class ExplainError extends Error {
  constructor(
    readonly kind: 'disabled' | 'refused' | 'failed',
    message: string,
    readonly reason?: ExplainRefusal,
  ) {
    super(message);
    this.name = 'ExplainError';
  }
}

const REFUSALS: Record<ExplainRefusal, string> = {
  'not-a-query': 'Only a query entry has a plan.',
  'masked-query': 'The query text was masked when it was recorded, so there is nothing to plan.',
  'not-select': 'Only a SELECT is planned: EXPLAIN is sent to your own database.',
  writes:
    'The statement writes, creates or locks something (a data-modifying WITH, SELECT … INTO, or FOR UPDATE), so it is not planned.',
  'several-statements': 'The statement holds more than one statement, so it is not planned.',
  'line-comment':
    'The statement has a line comment, and was recorded on one line: what followed the comment is inside it now, so it is not planned.',
  'executable-comment':
    'The statement has a MySQL /*! … */ comment, which MySQL runs, so it is not planned.',
  'backslash-in-quotes':
    'A quoted part of the statement holds a backslash, which databases disagree about, so it is not planned.',
  unterminated: 'A quote or a comment in the statement is never closed, so it is not planned.',
  'mixed-placeholders': 'The statement mixes $1 and ? placeholders, so it is not planned.',
  'unknown-connection':
    'The DataSource or Prisma client that recorded this query is not one this application holds now.',
  'several-prisma-clients':
    'More than one Prisma client is recorded, and a query does not say which one ran it.',
  'unsupported-database':
    'Plans are asked of Postgres, MySQL, MariaDB and SQLite; this database is none of them.',
  'parameters-mismatch': 'The recorded parameters do not match the placeholders in the statement.',
  'unreadable-parameters':
    'A recorded parameter is an object — a Buffer, a JSON value — which cannot be sent back as it was.',
  'masked-parameters': 'masked',
  'missing-parameters':
    'The statement has placeholders and no parameters were recorded for them, and this database has no generic plan.',
};

const refused = (reason: ExplainRefusal, message = REFUSALS[reason]): ExplainError =>
  new ExplainError('refused', message, reason);

const messageOf = (error: unknown): string => {
  const text = error instanceof Error ? error.message : String(error);
  const line =
    text
      .split('\n')
      .map((part) => part.trim())
      .find((part) => part !== '') ?? 'no message';
  const points = Array.from(line);
  return points.length > MAX_ERROR_LENGTH ? `${points.slice(0, MAX_ERROR_LENGTH).join('')}…` : line;
};

const TYPEORM_DIALECTS: Record<string, ExplainResult['database']> = {
  postgres: 'postgres',
  mysql: 'mysql',
  mariadb: 'mariadb',
  sqlite: 'sqlite',
  'better-sqlite3': 'sqlite',
};

const PRISMA_DIALECTS: Record<string, ExplainResult['database']> = {
  postgresql: 'postgres',
  postgres: 'postgres',
  mysql: 'mysql',
  sqlite: 'sqlite',
};

const dialectOf = (database: ExplainResult['database']): ExplainDialect =>
  database === 'mariadb' ? 'mysql' : database;

type Plain = string | number | boolean | null;

const isPlain = (value: unknown): value is Plain =>
  value === null || ['string', 'number', 'boolean'].includes(typeof value);

/** Waits for `work` until the deadline, and no longer. `work` itself is not stopped. */
const withDeadline = <T>(work: Promise<T>, ms: number): Promise<T> => {
  let timer: ReturnType<typeof setTimeout> | undefined;
  const deadline = new Promise<never>((_, reject) => {
    timer = setTimeout(
      () => reject(new ExplainError('failed', `The database did not answer within ${ms} ms.`)),
      ms,
    );
    timer.unref?.();
  });
  return Promise.race([work, deadline]).finally(() => clearTimeout(timer));
};

/** SQLite's `EXPLAIN QUERY PLAN` rows, drawn as the sqlite3 shell draws them. */
const sqliteTree = (rows: unknown): string => {
  const nodes = (Array.isArray(rows) ? rows : []).map((row) => {
    const record = row as Record<string, unknown>;
    return { id: Number(record.id), parent: Number(record.parent), detail: String(record.detail) };
  });
  const lines = ['QUERY PLAN'];
  const draw = (parent: number, indent: string): void => {
    const children = nodes.filter((node) => node.parent === parent);
    children.forEach((node, index) => {
      const last = index === children.length - 1;
      lines.push(`${indent}${last ? '`--' : '|--'}${node.detail}`);
      draw(node.id, `${indent}${last ? '   ' : '|  '}`);
    });
  };
  draw(0, '');
  return lines.join('\n');
};

const firstColumn = (rows: unknown, column: string): unknown =>
  Array.isArray(rows) && rows[0] && typeof rows[0] === 'object'
    ? (rows[0] as Record<string, unknown>)[column]
    : undefined;

/** A JSON plan as text: Postgres hands back a value, MySQL a string of JSON. */
const jsonText = (value: unknown): string => {
  if (typeof value === 'string') {
    try {
      return JSON.stringify(JSON.parse(value), null, 2);
    } catch {
      return value;
    }
  }
  return JSON.stringify(value ?? null, null, 2);
};

interface PlanRequest {
  statement: string;
  parameters: Plain[];
  /** Postgres only: plan without values. */
  generic: boolean;
}

/**
 * Asks the database that recorded a query for its plan.
 *
 * Only on demand, for an entry NestLens recorded — the request names an entry
 * by id and never carries SQL — and only for a statement that
 * {@link explainableStatement} reads as one SELECT. `EXPLAIN` alone: it
 * plans, and does not run, the statement. `EXPLAIN ANALYZE` is not offered,
 * because it runs it — a SELECT's volatile functions included — and the
 * recorded duration already says how long the run took.
 *
 * It is sent on the DataSource or Prisma client that recorded the query: on
 * Postgres inside a read-only transaction with `statement_timeout`, on MySQL
 * and MariaDB inside a read-only transaction, and always under
 * {@link EXPLAIN_TIMEOUT_MS}, after which the caller is answered and the
 * connection is given back once the database finishes. The recorded
 * parameters are sent with it. One that was masked when it was recorded is
 * not guessed at: Postgres 16 and later plan the statement without values
 * (`GENERIC_PLAN`), and every other database is refused with the reason.
 *
 * Allowed in `development`, `local` and `test` unless
 * `watchers.query.explain.allowedEnvironments` lists more — the gate request
 * replay has, read from the same variable.
 */
@Injectable()
export class QueryExplainService {
  private readonly logger = new InternalLogger(QueryExplainService.name);
  /** On, and allowed in the current environment. */
  readonly enabled: boolean;
  private readonly switchedOn: boolean;
  private readonly gate: EnvironmentGate;
  private readonly dataSources = new Map<string, ExplainDataSource>();
  private readonly prismaClients = new Set<ExplainPrismaClient>();
  private readonly maskReplacement: string;

  constructor(
    @Inject(NESTLENS_CONFIG) config: NestLensConfig,
    @Optional() masker?: DataMaskerService,
  ) {
    const query = resolveWatcherConfig(config.watchers?.query);
    const explain = resolveWatcherConfig<QueryExplainConfig>(query.explain);
    this.gate = environmentGate(config, explain.allowedEnvironments);
    this.switchedOn = query.enabled && explain.enabled;
    this.enabled = this.switchedOn && this.gate.allowed;
    this.maskReplacement = masker?.getMaskReplacement() ?? '***REDACTED***';
  }

  /** A DataSource the query watcher records, under the name its entries carry. */
  registerDataSource(name: string, dataSource: ExplainDataSource): () => void {
    this.dataSources.set(name, dataSource);
    return () => {
      if (this.dataSources.get(name) === dataSource) this.dataSources.delete(name);
    };
  }

  /** A Prisma client the query watcher records. */
  registerPrismaClient(client: ExplainPrismaClient): () => void {
    this.prismaClients.add(client);
    return () => this.prismaClients.delete(client);
  }

  async explain(entry: Entry): Promise<ExplainResult> {
    if (!this.enabled) {
      const { environment, variable } = this.gate;
      throw new ExplainError(
        'disabled',
        this.switchedOn
          ? `Query plans are not allowed in the '${environment}' environment (${variable}). ` +
              `Add '${environment}' to watchers.query.explain.allowedEnvironments to allow them there.`
          : 'Query plans are off: watchers.query.explain is false, or the query watcher is off.',
      );
    }
    if (entry.type !== 'query') throw refused('not-a-query');

    const { query, parameters, source, connection } = entry.payload;
    if (typeof query !== 'string' || query.includes(this.maskReplacement)) {
      throw refused('masked-query');
    }

    const target = this.targetFor(source, connection);
    const checked = explainableStatement(query, dialectOf(target.database));
    if (!checked.ok) throw refused(checked.reason);

    const values = this.valuesFor(parameters, checked.placeholders);
    const request: PlanRequest = {
      statement: checked.statement,
      parameters: values.parameters ?? [],
      generic: false,
    };

    const plan = await this.plan(target, request, values.missing);
    this.logger.log(`Planned query entry ${entry.id ?? '?'} on ${target.database}`);

    const truncated = plan.text.length > MAX_PLAN_LENGTH;
    return {
      entryId: entry.id,
      database: target.database,
      statement: checked.statement,
      format: plan.format,
      plan: truncated ? `${plan.text.slice(0, MAX_PLAN_LENGTH)}\n… (truncated)` : plan.text,
      generic: request.generic,
      truncated,
      ...(request.generic && values.missing
        ? {
            note: `Planned without the recorded values — ${values.missing} — as Postgres's generic plan, the one it uses when it cannot see them.`,
          }
        : {}),
    };
  }

  private targetFor(
    source: string | undefined,
    connection: string | undefined,
  ):
    | { kind: 'typeorm'; dataSource: ExplainDataSource; database: ExplainResult['database'] }
    | { kind: 'prisma'; client: ExplainPrismaClient; database: ExplainResult['database'] } {
    if (source === 'mongodb') {
      throw refused(
        'unsupported-database',
        "A MongoDB command has no SQL plan, and NestLens does not run MongoDB's explain command.",
      );
    }
    if (source === 'prisma') {
      if (this.prismaClients.size === 0) throw refused('unknown-connection');
      if (this.prismaClients.size > 1) throw refused('several-prisma-clients');
      const [client] = this.prismaClients;
      const database = PRISMA_DIALECTS[client._engineConfig?.activeProvider ?? ''];
      if (!database) throw refused('unsupported-database');
      return { kind: 'prisma', client, database };
    }

    const dataSource = this.dataSources.get(connection ?? 'default');
    if (!dataSource) throw refused('unknown-connection');
    const database = TYPEORM_DIALECTS[dataSource.options?.type ?? ''];
    if (!database) throw refused('unsupported-database');
    return { kind: 'typeorm', dataSource, database };
  }

  /**
   * The recorded parameters, checked against the statement's placeholders.
   * `missing` says why there are none to send, when the statement needs some.
   */
  private valuesFor(
    recorded: unknown,
    placeholders: Placeholders,
  ): { parameters?: Plain[]; missing?: string } {
    if (placeholders.count === 0) return { parameters: [] };

    if (typeof recorded === 'string' && recorded.includes(this.maskReplacement)) {
      return { missing: 'the parameters were masked when they were recorded' };
    }
    if (!Array.isArray(recorded) || recorded.length === 0) {
      return { missing: 'no parameters were recorded' };
    }

    const enough =
      placeholders.style === 'numbered'
        ? recorded.length >= placeholders.count
        : recorded.length === placeholders.count;
    if (!enough) throw refused('parameters-mismatch');

    const masked = recorded.findIndex((value) =>
      JSON.stringify(value ?? null).includes(this.maskReplacement),
    );
    if (masked !== -1) {
      return { missing: `parameter ${masked + 1} was masked when it was recorded` };
    }

    const parameters: Plain[] = [];
    for (const value of recorded) {
      if (!isPlain(value)) throw refused('unreadable-parameters');
      parameters.push(value);
    }
    return { parameters };
  }

  private async plan(
    target: ReturnType<QueryExplainService['targetFor']>,
    request: PlanRequest,
    missing: string | undefined,
  ): Promise<{ format: 'json' | 'text'; text: string }> {
    const refuseMissing = (): never => {
      throw missing?.includes('masked')
        ? refused(
            'masked-parameters',
            `Not planned: ${missing}, and ${target.database === 'postgres' ? 'this Postgres is older than 16, which' : 'this database'} cannot plan a statement without its values. Leave the column out of the masking terms to plan it with the value.`,
          )
        : refused('missing-parameters');
    };
    if (missing && target.database !== 'postgres') refuseMissing();

    try {
      return target.kind === 'typeorm'
        ? await this.planWithTypeOrm(
            target.dataSource,
            target.database,
            request,
            missing,
            refuseMissing,
          )
        : await this.planWithPrisma(
            target.client,
            target.database,
            request,
            missing,
            refuseMissing,
          );
    } catch (error) {
      if (error instanceof ExplainError) throw error;
      throw new ExplainError('failed', `The database could not plan it: ${messageOf(error)}`);
    }
  }

  private async planWithTypeOrm(
    dataSource: ExplainDataSource,
    database: ExplainResult['database'],
    request: PlanRequest,
    missing: string | undefined,
    refuseMissing: () => never,
  ): Promise<{ format: 'json' | 'text'; text: string }> {
    if (database === 'sqlite') {
      const rows = await withDeadline(
        dataSource.query(`EXPLAIN QUERY PLAN ${request.statement}`, request.parameters),
        EXPLAIN_TIMEOUT_MS,
      );
      return { format: 'text', text: sqliteTree(rows) };
    }

    const runner = dataSource.createQueryRunner();
    const work = (async () => {
      try {
        await runner.connect?.();
        if (database === 'postgres') {
          await runner.query('BEGIN TRANSACTION READ ONLY');
          await runner.query(`SET LOCAL statement_timeout = ${EXPLAIN_TIMEOUT_MS}`);
          if (missing) {
            const version = Number(
              firstColumn(await runner.query('SHOW server_version_num'), 'server_version_num'),
            );
            if (!(version >= GENERIC_PLAN_SINCE)) refuseMissing();
            request.generic = true;
          }
          const rows = await runner.query(
            `EXPLAIN (FORMAT JSON${request.generic ? ', GENERIC_PLAN' : ''}) ${request.statement}`,
            request.generic ? [] : request.parameters,
          );
          return { format: 'json' as const, text: jsonText(firstColumn(rows, 'QUERY PLAN')) };
        }

        await runner.query('START TRANSACTION READ ONLY');
        const rows = await runner.query(
          `EXPLAIN FORMAT=JSON ${request.statement}`,
          request.parameters,
        );
        return { format: 'json' as const, text: jsonText(firstColumn(rows, 'EXPLAIN')) };
      } finally {
        await Promise.resolve(runner.query('ROLLBACK')).catch(() => undefined);
        await Promise.resolve(runner.release()).catch(() => undefined);
      }
    })();
    work.catch(() => undefined);

    return withDeadline(work, EXPLAIN_TIMEOUT_MS);
  }

  private async planWithPrisma(
    client: ExplainPrismaClient,
    database: ExplainResult['database'],
    request: PlanRequest,
    missing: string | undefined,
    refuseMissing: () => never,
  ): Promise<{ format: 'json' | 'text'; text: string }> {
    if (database === 'sqlite') {
      const rows = await withDeadline(
        client.$queryRawUnsafe(`EXPLAIN QUERY PLAN ${request.statement}`, ...request.parameters),
        EXPLAIN_TIMEOUT_MS,
      );
      return { format: 'text', text: sqliteTree(rows) };
    }

    if (database !== 'postgres') {
      const rows = await withDeadline(
        client.$queryRawUnsafe(`EXPLAIN FORMAT=JSON ${request.statement}`, ...request.parameters),
        EXPLAIN_TIMEOUT_MS,
      );
      return { format: 'json', text: jsonText(firstColumn(rows, 'EXPLAIN')) };
    }

    if (missing) {
      const version = Number(
        firstColumn(await client.$queryRawUnsafe('SHOW server_version_num'), 'server_version_num'),
      );
      if (!(version >= GENERIC_PLAN_SINCE)) refuseMissing();
      request.generic = true;
    }
    if (!client.$transaction) throw refused('unsupported-database');

    const sql = `EXPLAIN (FORMAT JSON${request.generic ? ', GENERIC_PLAN' : ''}) ${request.statement}`;
    const values = request.generic ? [] : request.parameters;
    const work = client.$transaction(
      async (tx) => {
        await tx.$executeRawUnsafe?.('SET TRANSACTION READ ONLY');
        await tx.$executeRawUnsafe?.(`SET LOCAL statement_timeout = ${EXPLAIN_TIMEOUT_MS}`);
        return tx.$queryRawUnsafe(sql, ...values);
      },
      { maxWait: EXPLAIN_TIMEOUT_MS, timeout: EXPLAIN_TIMEOUT_MS },
    );
    work.catch(() => undefined);
    const rows = await withDeadline(work, EXPLAIN_TIMEOUT_MS);
    return { format: 'json', text: jsonText(firstColumn(rows, 'QUERY PLAN')) };
  }
}
