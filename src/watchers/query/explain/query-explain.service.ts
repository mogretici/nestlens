import { Inject, Injectable, Optional } from '@nestjs/common';
import { DataMaskerService } from '../../../core/data-masker.service';
import { withoutRecording } from '../../../core/unrecorded-calls';
import { InternalLogger } from '../../../core/internal-logger';
import { NESTLENS_CONFIG, NestLensConfig, QueryExplainConfig } from '../../../nestlens.config';
import { EnvironmentGate, environmentGate } from '../../../core/environment-gate';
import { Entry } from '../../../types';
import { resolveWatcherConfig } from '../../watcher-config';
import { DEFAULT_MASK_REPLACEMENT } from '../../../core/mask-replacement';
import { ExplainDialect, Placeholders, explainableStatement } from './explainable-statement';

/** How long the database is given to plan a statement, in milliseconds. */
export const EXPLAIN_TIMEOUT_MS = 5000;

/**
 * How many plans may be in flight at once. Each holds a connection of the
 * application's pool for up to {@link EXPLAIN_TIMEOUT_MS}; a third is refused
 * as busy, with a 429, rather than queued behind them.
 */
export const MAX_EXPLAINS_IN_FLIGHT = 2;

/** How much of a plan is returned, in characters. */
export const MAX_PLAN_LENGTH = 100_000;

/** How much of a database's refusal is returned, in characters. */
const MAX_ERROR_LENGTH = 500;

/**
 * Postgres 12 is the first with `plan_cache_mode`, which makes a prepared
 * statement's `EXECUTE` use the generic plan — the one Postgres plans without
 * the values. `EXPLAIN (GENERIC_PLAN)`, from 16, cannot be sent prepared: the
 * extended protocol binds a value for every `$n`, and measured on 17 the plan
 * is then the custom one for those values.
 */
const GENERIC_PLAN_SINCE = 120000;

/** Each generic plan prepares a statement of its own name on the connection, and deallocates it. */
let preparedStatements = 0;

/** A connection's query runner, as TypeORM's is. */
export interface ExplainQueryRunner {
  connect?(): Promise<unknown>;
  query(sql: string, parameters?: unknown[]): Promise<unknown>;
  release(): Promise<void> | void;
}

/** node-postgres's client: `query` takes a config, and `queryMode: 'extended'` prepares it. */
interface PostgresClient {
  query(config: { text: string; values: unknown[]; queryMode: 'extended' }): Promise<{
    rows?: unknown;
  }>;
}

const isPostgresClient = (value: unknown): value is PostgresClient =>
  typeof (value as { query?: unknown } | null | undefined)?.query === 'function';

/** A TypeORM DataSource, as much of one as a plan needs. */
export interface ExplainDataSource {
  options?: {
    type?: string;
    multipleStatements?: boolean;
    extra?: { multipleStatements?: boolean };
  };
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
  _engineConfig?: { activeProvider?: string; compilerWasm?: unknown };
}

/** Why a plan was not asked for. */
export type ExplainRefusal =
  | 'not-a-query'
  | 'masked-query'
  | 'literals-removed'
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
  | 'missing-parameters'
  | 'several-statements-allowed'
  | 'unprepared-statement';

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
    readonly kind: 'disabled' | 'refused' | 'failed' | 'busy',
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
  'literals-removed':
    'The statement was recorded with its literals replaced by ?, as it is where watchers.query.captureParameters is off, so the text that ran is not there to plan.',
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
  'several-statements-allowed':
    'This DataSource is configured with multipleStatements, so the driver would run a second statement; plans are not asked of it.',
  'unprepared-statement':
    'On the client engine Prisma sends a raw statement without parameters unprepared, and Postgres runs every statement in it; a plan is asked only for a statement with parameters, where Postgres refuses a second one.',
  'missing-parameters':
    'The statement has placeholders and no parameters were recorded for them, and this database has no generic plan. Parameters are recorded where watchers.query.captureParameters is on: by default in development, local and test.',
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

const nulls = (count: number): string => Array.from({ length: count }, () => 'NULL').join(', ');

/**
 * The plan Postgres uses when it cannot see the values: the statement is
 * prepared — sent prepared, so a second statement in it is refused — and its
 * `EXECUTE` with `NULL` for each value explained under
 * `plan_cache_mode = force_generic_plan`, which plans it as if no value were
 * known. The prepared statement is deallocated; `ROLLBACK` would not.
 */
const genericPlan = async (
  connection: PostgresClient,
  runner: ExplainQueryRunner,
  request: PlanRequest,
): Promise<string> => {
  const name = `nestlens_explain_${(preparedStatements += 1)}`;
  await runner.query('SET LOCAL plan_cache_mode = force_generic_plan');
  await connection.query({
    text: `PREPARE ${name} AS ${request.statement}`,
    values: [],
    queryMode: 'extended',
  });
  try {
    const { rows } = await connection.query({
      text: `EXPLAIN (FORMAT JSON) EXECUTE ${name}(${nulls(request.placeholders)})`,
      values: [],
      queryMode: 'extended',
    });
    return jsonText(firstColumn(rows, 'QUERY PLAN'));
  } finally {
    await Promise.resolve(runner.query(`DEALLOCATE ${name}`)).catch(() => undefined);
  }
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
  /** How many values the statement takes: what a generic plan binds as `NULL`. */
  placeholders: number;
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
 * not guessed at: Postgres 12 and later plan the statement without values
 * (its generic plan, through a prepared statement and `plan_cache_mode`), and
 * every other database is refused with the reason.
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
  private inFlight = 0;
  /**
   * Statements sent through a client whose query events arrive outside the
   * call's async context — Prisma 6's Rust query engine — told apart by their
   * text, one event each, while the plan is running and a second after.
   */
  private readonly ownStatements: { text: string; taken: boolean }[] = [];

  constructor(
    @Inject(NESTLENS_CONFIG) config: NestLensConfig,
    @Optional() masker?: DataMaskerService,
  ) {
    const query = resolveWatcherConfig(config.watchers?.query);
    const explain = resolveWatcherConfig<QueryExplainConfig>(query.explain);
    this.gate = environmentGate(config, explain.allowedEnvironments);
    this.switchedOn = query.enabled && explain.enabled;
    this.enabled = this.switchedOn && this.gate.allowed;
    this.maskReplacement = masker?.getMaskReplacement() ?? DEFAULT_MASK_REPLACEMENT;
  }

  /**
   * Whether a query the watcher is about to record is one of a plan's own,
   * on an engine that reports it outside the scope `withoutRecording` marks.
   * Each one claimed is taken once.
   */
  isOwnStatement(query: string): boolean {
    const claim = this.ownStatements.find(({ text, taken }) => !taken && text === query);
    if (!claim) return false;
    claim.taken = true;
    return true;
  }

  /** Marks the statements a plan is about to send, until it is done and a second after. */
  private expectStatements(statements: string[]): () => void {
    const claims = statements.map((text) => ({ text, taken: false }));
    this.ownStatements.push(...claims);
    return () => {
      const timer = setTimeout(() => {
        for (const claim of claims) {
          const index = this.ownStatements.indexOf(claim);
          if (index >= 0) this.ownStatements.splice(index, 1);
        }
      }, 1000);
      timer.unref?.();
    };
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

    const { query, parameters, source, connection, literalsRemoved } = entry.payload;
    if (typeof query !== 'string' || query.includes(this.maskReplacement)) {
      throw refused('masked-query');
    }
    if (literalsRemoved === true) throw refused('literals-removed');

    const target = this.targetFor(source, connection);
    const checked = explainableStatement(query, dialectOf(target.database));
    if (!checked.ok) throw refused(checked.reason);

    const values = this.valuesFor(parameters, checked.placeholders);
    const request: PlanRequest = {
      statement: checked.statement,
      parameters: values.parameters ?? [],
      placeholders: checked.placeholders.count,
      generic: false,
    };

    if (this.inFlight >= MAX_EXPLAINS_IN_FLIGHT) {
      throw new ExplainError(
        'busy',
        `${MAX_EXPLAINS_IN_FLIGHT} query plans are being asked for already; try again when one is done.`,
      );
    }
    this.inFlight += 1;
    let plan: Awaited<ReturnType<QueryExplainService['plan']>>;
    try {
      // In a scope the query watcher skips: the plan's statements are
      // NestLens's, not the application's, and recorded they were tagged
      // SLOW, reached alerting and were counted for N+1.
      plan = await withoutRecording(() => this.plan(target, request, values.missing));
    } finally {
      this.inFlight -= 1;
    }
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
            note: `Planned without the recorded values — ${values.missing} — as Postgres's generic plan, the one it uses when it cannot see them (plan_cache_mode = force_generic_plan).`,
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
            `Not planned: ${missing}, and ${target.database === 'postgres' ? 'this Postgres is older than 12, which' : 'this database'} cannot plan a statement without its values. Leave the column out of the masking terms to plan it with the value.`,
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

    if (
      database !== 'postgres' &&
      (dataSource.options?.multipleStatements === true ||
        dataSource.options?.extra?.multipleStatements === true)
    ) {
      throw refused('several-statements-allowed');
    }

    const runner = dataSource.createQueryRunner();
    let releaseClaims: () => void = () => undefined;
    const work = (async () => {
      try {
        const connection = await runner.connect?.();
        if (database === 'postgres') {
          // The plan goes on the driver's own client, prepared: in the
          // extended protocol Postgres takes one statement and refuses a
          // second. TypeORM sends a query without parameters in the simple
          // protocol, which runs all of them — measured on Postgres 17, a
          // COMMIT and a DELETE after the EXPLAIN both ran.
          if (!isPostgresClient(connection)) throw refused('unsupported-database');
          await runner.query('BEGIN TRANSACTION READ ONLY');
          await runner.query(`SET LOCAL statement_timeout = ${EXPLAIN_TIMEOUT_MS}`);
          if (missing) {
            const version = Number(
              firstColumn(await runner.query('SHOW server_version_num'), 'server_version_num'),
            );
            if (!(version >= GENERIC_PLAN_SINCE)) refuseMissing();
            request.generic = true;
            return {
              format: 'json' as const,
              text: await genericPlan(connection, runner, request),
            };
          }
          const { rows } = await connection.query({
            text: `EXPLAIN (FORMAT JSON) ${request.statement}`,
            values: request.parameters,
            queryMode: 'extended',
          });
          return { format: 'json' as const, text: jsonText(firstColumn(rows, 'QUERY PLAN')) };
        }

        // mysql2 answers in a callback outside the call's async context, so
        // TypeORM reports these where `withoutRecording` cannot mark them:
        // they are claimed by their text instead.
        const explain = `EXPLAIN FORMAT=JSON ${request.statement}`;
        releaseClaims = this.expectStatements(['START TRANSACTION READ ONLY', explain, 'ROLLBACK']);
        await runner.query('START TRANSACTION READ ONLY');
        const rows = await runner.query(explain, request.parameters);
        return { format: 'json' as const, text: jsonText(firstColumn(rows, 'EXPLAIN')) };
      } finally {
        await Promise.resolve(runner.query('ROLLBACK')).catch(() => undefined);
        await Promise.resolve(runner.release()).catch(() => undefined);
        releaseClaims();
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
    // Prisma 6's Rust query engine reports its statements outside the call's
    // async context, where `withoutRecording` cannot mark them, so they are
    // claimed by their text. Its transaction's BEGIN and COMMIT or ROLLBACK
    // are claimed too: an application's own, at the same moment, could be
    // left out in their place.
    const rustEngine = !client._engineConfig?.compilerWasm;
    const sent = (statements: string[]): (() => void) =>
      rustEngine ? this.expectStatements(statements) : () => undefined;

    if (database === 'sqlite') {
      const sql = `EXPLAIN QUERY PLAN ${request.statement}`;
      const done = sent([sql]);
      try {
        const rows = await withDeadline(
          client.$queryRawUnsafe(sql, ...request.parameters),
          EXPLAIN_TIMEOUT_MS,
        );
        return { format: 'text', text: sqliteTree(rows) };
      } finally {
        done();
      }
    }

    if (database !== 'postgres') {
      const sql = `EXPLAIN FORMAT=JSON ${request.statement}`;
      const done = sent([sql]);
      try {
        const rows = await withDeadline(
          client.$queryRawUnsafe(sql, ...request.parameters),
          EXPLAIN_TIMEOUT_MS,
        );
        return { format: 'json', text: jsonText(firstColumn(rows, 'EXPLAIN')) };
      } finally {
        done();
      }
    }

    // Prisma's client engine hands a raw statement to the driver adapter,
    // which sends one without parameters unprepared — and Postgres then runs
    // every statement in it (measured on 7.10.1 with @prisma/adapter-pg: a
    // DELETE after the EXPLAIN ran). With parameters it is prepared, and a
    // second statement is refused. The Rust engine prepares every raw
    // statement (measured on 6.19.3). A generic plan's PREPARE takes no
    // parameters, so it is the Rust engine's only.
    if (!rustEngine && (missing || request.parameters.length === 0)) {
      throw refused('unprepared-statement');
    }
    if (missing) {
      const show = 'SHOW server_version_num';
      const shown = sent([show]);
      let version: number;
      try {
        version = Number(firstColumn(await client.$queryRawUnsafe(show), 'server_version_num'));
      } finally {
        shown();
      }
      if (!(version >= GENERIC_PLAN_SINCE)) refuseMissing();
      request.generic = true;
    }
    if (!client.$transaction) throw refused('unsupported-database');

    const name = `nestlens_explain_${(preparedStatements += 1)}`;
    const timeout = `SET LOCAL statement_timeout = ${EXPLAIN_TIMEOUT_MS}`;
    const plain = `EXPLAIN (FORMAT JSON) ${request.statement}`;
    const prepare = `PREPARE ${name} AS ${request.statement}`;
    const execute = `EXPLAIN (FORMAT JSON) EXECUTE ${name}(${nulls(request.placeholders)})`;
    const deallocate = `DEALLOCATE ${name}`;
    const forceGeneric = 'SET LOCAL plan_cache_mode = force_generic_plan';
    const done = sent([
      'BEGIN',
      'SET TRANSACTION READ ONLY',
      timeout,
      ...(request.generic ? [forceGeneric, prepare, execute, deallocate] : [plain]),
      'COMMIT',
      'ROLLBACK',
    ]);

    try {
      const work = client.$transaction(
        async (tx) => {
          await tx.$executeRawUnsafe?.('SET TRANSACTION READ ONLY');
          await tx.$executeRawUnsafe?.(timeout);
          if (!request.generic) return tx.$queryRawUnsafe(plain, ...request.parameters);
          await tx.$executeRawUnsafe?.(forceGeneric);
          await tx.$executeRawUnsafe?.(prepare);
          try {
            return await tx.$queryRawUnsafe(execute);
          } finally {
            await tx.$executeRawUnsafe?.(deallocate);
          }
        },
        { maxWait: EXPLAIN_TIMEOUT_MS, timeout: EXPLAIN_TIMEOUT_MS },
      );
      work.catch(() => undefined);
      const rows = await withDeadline(work, EXPLAIN_TIMEOUT_MS);
      return { format: 'json', text: jsonText(firstColumn(rows, 'QUERY PLAN')) };
    } finally {
      done();
    }
  }
}
