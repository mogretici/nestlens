import {
  Inject,
  Injectable,
  OnApplicationBootstrap,
  OnModuleDestroy,
  Optional,
} from '@nestjs/common';
import { DiscoveryService } from '@nestjs/core';
import { CollectorService } from '../../core/collector.service';
import { NestLensConfig, NESTLENS_CONFIG, QueryWatcherConfig } from '../../nestlens.config';
import { QueryEntry } from '../../types';
import {
  isLikelyTypeORMDataSource,
  prismaBaseOf,
  PrismaClient,
  PrismaMiddlewareParams,
  PrismaLogEvent,
  PrismaQueryEvent,
  TypeORMDataSourceLike,
  TypeORMLoggerLike,
} from './types';
import { NestLensQuerySubscriber } from './typeorm-subscriber';
import { NestLensTypeOrmLogger } from './typeorm-logger';
import { OneRecordPerQuery } from './one-record-per-query';
import { NPlusOneDetector } from './n-plus-one-detector';
import {
  ExplainDataSource,
  ExplainPrismaClient,
  QueryExplainService,
} from './explain/query-explain.service';
import { cachedSqlFingerprint } from './sql-fingerprint';
import { currentRequestId } from '../../core/request-context';
import { isUnrecorded } from '../../core/unrecorded-calls';
import { MongoCommandMonitor } from './mongodb';
import { resolveWatcherConfig } from '../watcher-config';
import { ReportsWatcherStatus, WatcherStatus, switchedOff, watcherDocs } from '../watcher-status';
import { WatcherStatusService } from '../watcher-status.service';
import { InternalLogger } from '../../core/internal-logger';
import { resolveSensitiveParams } from '../../core/data-masker.service';
import { maskReplacementOf } from '../../core/mask-replacement';
import { recordsQueryParameters } from '../../core/query-parameters';
import { createTermMatcher } from '../../core/term-matcher';
import { cachedParameterColumns } from './parameter-columns';
import { redactErrorValues } from './error-values';
import { cachedRemoveSqlLiterals, SqlDialect } from './sql-literals';
import { copyOf, notCaptured } from '../not-captured';

export interface QueryData {
  query: string;
  parameters?: unknown[];
  duration: number;
  source: string;
  connection?: string;
  requestId?: string;
  success?: boolean;
  error?: unknown;
  /** The SQL the connection speaks, where it is known: how its literals are read. */
  dialect?: SqlDialect;
}

/** TypeORM's `type`s, by the SQL they speak. */
const TYPEORM_DIALECTS: Record<string, SqlDialect> = {
  postgres: 'postgres',
  cockroachdb: 'postgres',
  'aurora-postgres': 'postgres',
  mysql: 'mysql',
  mariadb: 'mysql',
  'aurora-mysql': 'mysql',
  // better-sqlite3 is built with SQLITE_DQS=0: a double-quoted run is a name.
  'better-sqlite3': 'sqlite',
  // The rest are not measured, so a double-quoted run may be a string.
  sqlite: 'sqlite-dqs',
  sqljs: 'sqlite-dqs',
  capacitor: 'sqlite-dqs',
  cordova: 'sqlite-dqs',
  expo: 'sqlite-dqs',
  'react-native': 'sqlite-dqs',
  nativescript: 'sqlite-dqs',
};

/** Prisma's `activeProvider`s, by the SQL they speak. */
const PRISMA_DIALECTS: Record<string, SqlDialect> = {
  postgresql: 'postgres',
  postgres: 'postgres',
  cockroachdb: 'postgres',
  mysql: 'mysql',
  // Prisma 6's Rust query engine takes `SELECT "x"` as a string (measured);
  // on `@prisma/adapter-better-sqlite3` it is a name — see `prismaDialectOf`.
  sqlite: 'sqlite-dqs',
};

/** The SQL a Prisma client speaks, from its engine configuration. */
const prismaDialectOf = (client: unknown): SqlDialect | undefined => {
  const config = (
    client as { _engineConfig?: { activeProvider?: string; adapter?: { adapterName?: string } } }
  )._engineConfig;
  const dialect = PRISMA_DIALECTS[config?.activeProvider ?? ''];
  return dialect === 'sqlite-dqs' &&
    config?.adapter?.adapterName === '@prisma/adapter-better-sqlite3'
    ? 'sqlite'
    : dialect;
};

/** A query event's parameters arrive as JSON text: `'["x",-1,0]'`. */
const parseQueryParams = (params: string | undefined): unknown[] | undefined => {
  if (!params) return undefined;
  try {
    const parsed: unknown = JSON.parse(params);
    return Array.isArray(parsed) ? parsed : [parsed];
  } catch {
    return [params];
  }
};

/*
 * Registry symbols, so every copy of the library sees the same marks. A copy
 * from before 0.20 marked with `true`, never cleared it, and held no listener
 * it could hand over: that mark is read as nobody's, and the object is
 * attached to again. A deliberate trade-off, because `true` cannot say whether
 * that copy is still running: if it is, both record, and a Prisma client
 * carries its `query` listener beside this one's.
 */
const TYPEORM_ATTACHED = Symbol.for('nestlens:typeorm-query-watcher-attached');
const PRISMA_ATTACHED = Symbol.for('nestlens:prisma-query-watcher-attached');

/**
 * Statements that are part of running others, not queries of their own: an
 * ORM opens and closes a transaction around every write, and a loop of writes
 * is reported by its writes.
 */
const TRANSACTION_CONTROL = /^(begin|commit|rollback|savepoint|release|start transaction|end)\b/;

/**
 * MongoDB commands that are part of another: a cursor's `getMore` round trips
 * read one query's result, and a transaction's commit or abort closes the
 * writes it holds.
 */
const NOT_A_MONGODB_QUERY = /(^|\.)(getMore|commitTransaction|abortTransaction)(\(|$)/i;

/** What an attach failure is reported by: its message, never the object it concerned. */
const messageOf = (error: unknown): string =>
  error instanceof Error ? error.message : String(error);

/** How much of a failed query's error is recorded. */
const MAX_ERROR_LENGTH = 500;

/**
 * What a failed query's entry says went wrong: one line of the error's
 * message, at most 500 characters (code points) — the first, where every SQL
 * driver says what failed, and for Prisma the last, after its code.
 *
 * Not the whole message. A Prisma message prints the call it rejected,
 * argument values included — a password in a `create()` among them — between
 * its `Invalid \`prisma.user.create()\` invocation` header and the line that
 * says what failed, and a driver's message is free text of any length. The
 * line kept can quote a value (MySQL's `Duplicate entry '<value>' for key`):
 * `redact`, where parameters are not recorded, takes it out before the line is
 * cut, so a cut cannot leave half of one.
 */
const errorSummary = (
  error: unknown,
  source: string | undefined,
  redact: (line: string) => string = (line) => line,
): string => {
  const lines = messageOf(error ?? 'The query failed')
    .split('\n')
    .map((line) => line.trim())
    .filter((line) => line !== '');
  // A Prisma message opens with `Invalid \`prisma.user.create()\` invocation`,
  // then the call site and the call itself — its argument values — and ends
  // with what failed. That last line is the one that says something, and
  // the only one free of the arguments.
  const line = (source === 'prisma' ? lines[lines.length - 1] : lines[0]) ?? 'The query failed';
  const code = (error as { code?: unknown } | null | undefined)?.code;
  const said = redact(line);
  const summary =
    source === 'prisma' && typeof code === 'string' && code !== '' ? `${code}: ${said}` : said;

  // Cut on code points: a UTF-16 cut can split a surrogate pair and leave half
  // an emoji or CJK extension character at the end.
  const points = Array.from(summary);
  return points.length > MAX_ERROR_LENGTH
    ? `${points.slice(0, MAX_ERROR_LENGTH).join('')}… (truncated)`
    : summary;
};

/** A watcher of another application that found an object held, and takes it when it is let go. */
interface Waiter {
  watcher: QueryWatcher;
  takeOver: () => void;
}

/**
 * Who records a DataSource or a Prisma client, and who is waiting to, kept on
 * the object.
 *
 * One watcher records an object at a time. Another application's watcher that
 * finds it held queues; when the holder closes, the first in the queue takes
 * it over. Counting it as held at bootstrap and leaving it there went stale
 * the moment the holder closed: the status said another application recorded
 * it while nothing did.
 */
interface Holding {
  owner?: QueryWatcher;
  waiting: Waiter[];
}

/** What was put on a DataSource, so it can be taken off again. */
interface AttachedDataSource {
  dataSource: TypeORMDataSourceLike;
  holding: Holding;
  subscriber: NestLensQuerySubscriber;
  wrapped: NestLensTypeOrmLogger;
  original: TypeORMLoggerLike | undefined;
}

/**
 * A Prisma client's holding. Prisma can add a middleware or a `query` listener
 * and cannot remove either, so the one installed stays for the life of the
 * client and forwards to whichever watcher owns it.
 */
type PrismaAttachment = Holding;

type MarkedPrismaClient = PrismaClient & { [PRISMA_ATTACHED]?: PrismaAttachment | true };

type MarkedDataSource = TypeORMDataSourceLike & { [TYPEORM_ATTACHED]?: Holding | true };

/** How attaching to one object went. */
type Attached = 'attached' | 'held-elsewhere' | 'none';

/**
 * How attaching to a Prisma client went. `events-outside-requests` is a client
 * on the Rust query engine, whose query events arrive outside the request
 * that ran them.
 */
type PrismaAttached =
  | 'middleware'
  | 'events'
  | 'events-outside-requests'
  | 'events-unlogged'
  | 'held-elsewhere'
  | 'none';

@Injectable()
export class QueryWatcher implements OnApplicationBootstrap, OnModuleDestroy, ReportsWatcherStatus {
  private readonly logger = new InternalLogger(QueryWatcher.name);
  private readonly config: QueryWatcherConfig;
  /** What `onApplicationBootstrap` attached to, which is what the status reports. */
  private readonly attached = {
    dataSources: 0,
    prismaClients: 0,
    unloggedPrismaClients: 0,
    /** Of `prismaClients`, those whose queries arrive outside their request. */
    prismaClientsOutsideRequests: 0,
    heldElsewhere: 0,
    /** DataSources and clients found and not attached to, at bootstrap or at a take-over. */
    failed: 0,
  };
  /** The last of those failures' messages: only the message, never the object it was about. */
  private lastAttachError?: string;
  /** It attaches during bootstrap, so the startup report waits for it. */
  private readonly releaseStartupReport: () => void;
  private readonly attachedDataSources: AttachedDataSource[] = [];
  private readonly ownedPrismaClients: PrismaAttachment[] = [];
  /** Holdings this watcher queues on, so closing first leaves the queue. */
  private readonly waitingOn: Holding[] = [];
  /** What it handed the explain service, taken back when it closes. */
  private readonly explainable: (() => void)[] = [];
  private readonly mongo = new MongoCommandMonitor((data) => this.handleQuery(data), this.logger);
  /** `captureParameters`, or by default whether this is an environment a plan may be asked in. */
  private readonly recordsParameters: boolean;
  /** Whether `captureParameters` keeps them out, decided once; each entry gets a copy. */
  private readonly parametersKeptOut: Pick<QueryEntry['payload'], 'notCaptured'>;
  /** Whether a column's name is one a body or query parameter would be masked under. */
  private readonly isSensitiveColumn: (column: string) => boolean;
  private readonly maskReplacement: string;

  constructor(
    private readonly collector: CollectorService,
    private readonly discoveryService: DiscoveryService,
    @Inject(NESTLENS_CONFIG)
    private readonly nestlensConfig: NestLensConfig,
    @Optional() statusService?: WatcherStatusService,
    @Optional() private readonly nPlusOne?: NPlusOneDetector,
    @Optional() private readonly explainer?: QueryExplainService,
  ) {
    const watcherConfig = nestlensConfig.watchers?.query;
    this.config = resolveWatcherConfig(watcherConfig, { slowThreshold: 100 });
    this.releaseStartupReport = statusService?.holdStartupReport() ?? (() => undefined);

    const masking = nestlensConfig.security?.dataMasking;
    this.recordsParameters = recordsQueryParameters(nestlensConfig);
    this.parametersKeptOut = notCaptured({
      field: 'parameters',
      option: 'watchers.query.captureParameters',
      on: this.recordsParameters,
    });
    this.isSensitiveColumn = createTermMatcher(resolveSensitiveParams(masking?.sensitiveParams));
    this.maskReplacement = maskReplacementOf(masking?.maskReplacement);
  }

  watcherStatus(): WatcherStatus {
    if (!this.config.enabled) return switchedOff(watcherDocs('watchers/query'));

    const { dataSources, prismaClients, unloggedPrismaClients } = this.attached;
    const mongo = this.mongo.counts;
    const heldElsewhere = this.attached.heldElsewhere + mongo.heldElsewhere;

    if (dataSources + prismaClients + mongo.clients > 0) {
      const found = [
        dataSources > 0 ? `${dataSources} TypeORM DataSource${dataSources === 1 ? '' : 's'}` : '',
        prismaClients > 0 ? `${prismaClients} Prisma client${prismaClients === 1 ? '' : 's'}` : '',
        mongo.clients > 0 ? `${mongo.clients} MongoDB client${mongo.clients === 1 ? '' : 's'}` : '',
      ].filter(Boolean);
      const listed =
        found.length > 1
          ? `${found.slice(0, -1).join(', ')} and ${found[found.length - 1]}`
          : found[0];
      const outside = this.attached.prismaClientsOutsideRequests;
      // A client that reports nothing, or reports outside its request, is
      // said beside what is recorded.
      const silent = [
        mongo.unmonitored > 0 ? MongoCommandMonitor.unmonitoredReason(mongo.unmonitored) : '',
        mongo.unopened > 0 ? MongoCommandMonitor.unopenedReason(mongo.unopened) : '',
        outside > 0
          ? `${outside} of the Prisma clients run${outside === 1 ? 's' : ''} Prisma's Rust query ` +
            'engine, which reports each query outside the request that ran it: those queries ' +
            'belong to no request, and N+1 detection cannot count them. Prisma 7 keeps them ' +
            'together, as does Prisma 6 with engineType = "client" in the generator block and ' +
            'a driver adapter.'
          : '',
      ].filter(Boolean);

      return {
        state: 'recording',
        reason: [`Recording the queries of ${listed}.`, ...silent].join(' '),
        docs: watcherDocs(
          outside > 0
            ? 'integrations/prisma#requests-and-n1-detection'
            : 'watchers/query#usage-example',
        ),
      };
    }

    if (this.attached.failed + mongo.failed > 0) {
      return {
        state: 'waiting',
        reason: `NestLens found ${this.attached.failed + mongo.failed} DataSource(s) or database client(s) and could not attach to them: ${this.lastAttachError ?? this.mongo.lastError ?? 'unknown error'}.`,
        docs: watcherDocs('watchers/query#usage-example'),
      };
    }

    if (heldElsewhere > 0) {
      return {
        state: 'waiting',
        reason: `${heldElsewhere} DataSource(s) or database client(s) are recorded by another application's NestLens in this process, so this one records none of them.`,
        docs: watcherDocs('watchers/query#usage-example'),
      };
    }

    if (unloggedPrismaClients > 0) {
      return {
        state: 'waiting',
        reason: `${unloggedPrismaClients} Prisma client(s) were built without query logging, so they report no queries.`,
        docs: watcherDocs('integrations/prisma#prisma-614-and-later-one-constructor-option'),
      };
    }

    if (mongo.unmonitored > 0) {
      return {
        state: 'waiting',
        reason: MongoCommandMonitor.unmonitoredReason(mongo.unmonitored),
        docs: watcherDocs('integrations/mongodb#monitorcommands'),
      };
    }

    if (mongo.unopened > 0) {
      return {
        state: 'waiting',
        reason: MongoCommandMonitor.unopenedReason(mongo.unopened),
        docs: watcherDocs('integrations/mongodb#setup'),
      };
    }

    return {
      state: 'waiting',
      reason:
        "No TypeORM DataSource, Prisma client or MongoDB client was found among the application's providers.",
      docs: watcherDocs('watchers/query#usage-example'),
    };
  }

  onApplicationBootstrap(): void {
    try {
      this.attach();
    } finally {
      this.releaseStartupReport();
    }
  }

  /**
   * Gives back every DataSource and Prisma client it attached to.
   *
   * The marks that stop two watchers attaching to one object were never taken
   * off, so after an application closed — `nest start --hmr`, a test suite,
   * two applications in one process — the next found them and attached to
   * nothing, while the closed application's collector went on being called.
   */
  onModuleDestroy(): void {
    for (const forget of this.explainable.splice(0)) forget();

    for (const holding of this.waitingOn) {
      holding.waiting = holding.waiting.filter((waiter) => waiter.watcher !== this);
    }
    this.waitingOn.length = 0;

    for (const { dataSource, holding, subscriber, wrapped, original } of this.attachedDataSources) {
      const index = dataSource.subscribers?.indexOf(subscriber) ?? -1;
      if (index >= 0) dataSource.subscribers?.splice(index, 1);

      if (dataSource.logger === wrapped) {
        try {
          (dataSource as { logger: TypeORMLoggerLike | undefined }).logger = original;
        } catch {
          // A getter-only logger was never replaced in the first place.
        }
      }

      if (holding.owner !== this) continue;
      holding.owner = undefined;

      if (!this.handOver(holding)) delete (dataSource as MarkedDataSource)[TYPEORM_ATTACHED];
    }
    this.attachedDataSources.length = 0;

    for (const attachment of this.ownedPrismaClients) {
      if (attachment.owner !== this) continue;
      attachment.owner = undefined;
      this.handOver(attachment);
    }
    this.ownedPrismaClients.length = 0;

    this.mongo.release();
  }

  /**
   * Gives a released object to the first waiter that can take it. Says
   * whether one did.
   *
   * A waiter that throws must not stop this application closing or keep the
   * object from the next in line: the failure is said, the mark is left with
   * no owner, and the next waiter is asked.
   */
  private handOver(holding: Holding): boolean {
    for (let next = holding.waiting.shift(); next; next = holding.waiting.shift()) {
      try {
        next.takeOver();
      } catch (error) {
        holding.owner = undefined;
        this.logger.warn(
          `An application waiting to record queries could not take them over: ${messageOf(error)}`,
        );
        continue;
      }

      if (holding.owner) return true;
    }

    return false;
  }

  private countAttachFailure(error: unknown): void {
    this.attached.failed += 1;
    this.lastAttachError = messageOf(error);
  }

  /** Queues on a holding, once, to take the object over when its holder lets go. */
  private wait(holding: Holding, takeOver: () => void): void {
    if (this.waitingOn.includes(holding)) return;

    this.attached.heldElsewhere += 1;
    this.waitingOn.push(holding);
    holding.waiting.push({
      watcher: this,
      takeOver: () => {
        this.attached.heldElsewhere -= 1;
        this.waitingOn.splice(this.waitingOn.indexOf(holding), 1);
        try {
          takeOver();
        } catch (error) {
          // Counted here, where the status is read; the holder says it in its warning.
          this.countAttachFailure(error);
          throw error;
        }
      },
    });
  }

  private attach(): void {
    if (!this.config.enabled) {
      return;
    }

    /*
     * Both halves find what they attach to by its shape, in Nest's own
     * container, so neither needs the package to be resolvable from here —
     * and asking was a way to answer *no* while the client sat in the
     * container: `require.resolve` runs from NestLens's own directory, which
     * under pnpm's layout or in a monorepo is not where the application's
     * dependencies are.
     */
    this.attachTypeORM();
    this.attachPrisma();
    this.mongo.attachAll(this.discoveryService.getProviders());
  }

  private attachTypeORM(): void {
    try {
      const dataSources = this.discoverTypeORMDataSources();
      let attached = 0;
      for (const ds of dataSources) {
        try {
          if (this.attachToDataSource(ds) === 'attached') attached++;
        } catch (error) {
          this.countAttachFailure(error);
          this.logger.warn(`Could not attach to a TypeORM DataSource: ${messageOf(error)}`);
        }
      }
      this.attached.dataSources += attached;
      if (attached > 0) {
        this.logger.log(`TypeORM query watcher attached to ${attached} DataSource(s)`);
      }
    } catch (error) {
      this.logger.debug(`TypeORM attach skipped: ${String(error)}`);
    }
  }

  private discoverTypeORMDataSources(): TypeORMDataSourceLike[] {
    const seen = new WeakSet<object>();
    const out: TypeORMDataSourceLike[] = [];
    for (const wrapper of this.discoveryService.getProviders()) {
      const instance = wrapper.instance as unknown;
      if (
        instance &&
        typeof instance === 'object' &&
        !seen.has(instance as object) &&
        isLikelyTypeORMDataSource(instance)
      ) {
        seen.add(instance as object);
        out.push(instance);
      }
    }
    return out;
  }

  private attachToDataSource(ds: TypeORMDataSourceLike): Attached {
    const marked = ds as MarkedDataSource;
    const mark = marked[TYPEORM_ATTACHED];
    const holding: Holding = typeof mark === 'object' ? mark : { waiting: [] };
    if (holding.owner === this) return 'none';
    if (holding.owner) {
      this.wait(holding, () => {
        if (this.attachToDataSource(ds) !== 'attached') return;
        this.attached.dataSources += 1;
        this.logger.log(
          'TypeORM query watcher attached to 1 DataSource(s), from an application that closed',
        );
      });
      return 'held-elsewhere';
    }

    const connectionName = ds.options?.name ?? 'default';

    // Installed before the mark names this watcher, so a DataSource that
    // refuses the subscriber is not left marked as held by it.
    const dialect = TYPEORM_DIALECTS[ds.options?.type ?? ''];
    const failures = new OneRecordPerQuery(
      (data) => this.handleQuery(dialect ? { ...data, dialect } : data),
      ds.options?.type,
    );
    const subscriber = new NestLensQuerySubscriber(failures.broadcast, connectionName);
    if (Array.isArray(ds.subscribers)) {
      ds.subscribers.push(subscriber as unknown);
    }

    const original = ds.logger;
    const wrapped = new NestLensTypeOrmLogger(failures.logged, connectionName, original);
    try {
      (ds as { logger: TypeORMLoggerLike }).logger = wrapped;
    } catch {
      // Some DataSource implementations expose logger via a getter only.
      // Subscriber alone still covers the success path in that case.
    }

    holding.owner = this;
    marked[TYPEORM_ATTACHED] = holding;
    this.attachedDataSources.push({ dataSource: ds, holding, subscriber, wrapped, original });
    const runnable = ds as Partial<ExplainDataSource>;
    if (
      this.explainer &&
      typeof runnable.query === 'function' &&
      typeof runnable.createQueryRunner === 'function'
    ) {
      this.explainable.push(
        this.explainer.registerDataSource(connectionName, runnable as ExplainDataSource),
      );
    }
    return 'attached';
  }

  /**
   * Finds the Prisma client the way the TypeORM half finds a DataSource.
   *
   * This looked at `global.prisma` and nowhere else — the singleton pattern a
   * Next.js application uses, and not how a Nest application holds a client. A
   * `PrismaService extends PrismaClient` registered as a provider, which is
   * what the documentation for this library and Prisma's own Nest guide both
   * show, was never found: *Database queries (TypeORM/Prisma auto-detected)*
   * recorded TypeORM's and none of Prisma's.
   *
   * The container knows every provider, and a client is recognisable by the
   * methods this watcher is about to call.
   */
  private attachPrisma(): void {
    try {
      let attached = 0;

      let unlogged = 0;
      let outside = 0;
      const clients = this.discoverPrismaClients();
      const globalPrisma = prismaBaseOf((global as Record<string, unknown>)['prisma']);
      if (globalPrisma && !clients.includes(globalPrisma)) {
        clients.push(globalPrisma);
      }

      for (const client of clients) {
        let outcome: ReturnType<QueryWatcher['attachPrismaClient']>;
        try {
          outcome = this.attachPrismaClient(client);
        } catch (error) {
          this.countAttachFailure(error);
          this.logger.warn(`Could not attach to a Prisma client: ${messageOf(error)}`);
          continue;
        }
        if (outcome === 'none' || outcome === 'held-elsewhere') continue;
        attached += 1;
        if (outcome === 'events-unlogged') unlogged += 1;
        if (outcome === 'events-outside-requests') outside += 1;
        this.countPrismaClient(outcome);
      }

      if (attached > 0) {
        this.logger.log(`Prisma query watcher attached to ${attached} client(s)`);
      }

      if (unlogged > 0) this.warnUnlogged(unlogged);
      if (outside > 0) this.warnOutsideRequests(outside);
    } catch (error) {
      this.logger.debug(`Prisma attach skipped: ${String(error)}`);
    }
  }

  private warnUnlogged(count: number): void {
    this.logger.warn(
      `${count} Prisma client(s) were built without query logging, so their queries are ` +
        'not being recorded. Prisma 6.14 removed the middleware API, and from 6.14 on a client ' +
        'reports its queries only when it is constructed with query logging: new ' +
        "PrismaClient({ log: [{ emit: 'event', level: 'query' }] }), or super({ log: [...] }) " +
        "in a PrismaService. log: ['query'] works as well, and also prints every query.",
    );
  }

  private warnOutsideRequests(count: number): void {
    this.logger.warn(
      `${count} Prisma client(s) run Prisma's Rust query engine, which reports each query ` +
        'outside the request that ran it: their queries are recorded, but belong to no ' +
        "request, so a request's page does not list them and N+1 detection cannot count them. " +
        'Prisma 7 keeps them together, as does Prisma 6 with engineType = "client" in the ' +
        'generator block and a driver adapter passed to the constructor.',
    );
  }

  /** A client released by the application that held it, now this watcher's. */
  private takeOverPrismaClient(client: PrismaClient): void {
    const outcome = this.attachPrismaClient(client);
    this.countPrismaClient(outcome);
    if (outcome === 'none' || outcome === 'held-elsewhere') return;

    this.logger.log(
      'Prisma query watcher attached to 1 client(s), from an application that closed',
    );
    if (outcome === 'events-unlogged') this.warnUnlogged(1);
    if (outcome === 'events-outside-requests') this.warnOutsideRequests(1);
  }

  private discoverPrismaClients(): PrismaClient[] {
    const seen = new WeakSet<object>();
    const clients: PrismaClient[] = [];

    for (const wrapper of this.discoveryService.getProviders()) {
      // A client built with `$extends` is recorded through the client it was
      // built from, so the base and every extension of it are one client.
      const client = prismaBaseOf(wrapper.instance as unknown);

      if (client && !seen.has(client as object)) {
        seen.add(client as object);
        clients.push(client);
      }
    }

    return clients;
  }

  /**
   * Attaches to a client by whichever API its Prisma has.
   *
   * `$use`, the middleware API of Prisma 6.13 and earlier, records each operation
   * as `Model.action`. Prisma 6.14 removed it, and 6.14 and 7 offer the `query` log
   * event instead — the SQL, its parameters and how long it took — which a
   * client emits only when it was built with query logging. Whether it was is
   * read from the client's engine configuration, so a client that will never
   * emit is reported rather than left recording nothing in silence. Measured
   * against @prisma/client 6.19.3 and 7.10.1.
   */
  private attachPrismaClient(client: PrismaClient): PrismaAttached {
    // One client can be injected into many providers, and the global may be
    // the same object again.
    const marked = client as MarkedPrismaClient;
    if (!client.$use && !client.$on) return 'none';

    const mark = marked[PRISMA_ATTACHED];
    const existing = typeof mark === 'object' ? mark : undefined;
    if (existing?.owner === this) return 'none';
    if (existing?.owner) {
      this.wait(existing, () => this.takeOverPrismaClient(client));
      return 'held-elsewhere';
    }

    const attachment: PrismaAttachment = existing ?? { waiting: [] };

    if (!existing) {
      this.installPrismaRecording(client, attachment);
      Object.defineProperty(marked, PRISMA_ATTACHED, {
        value: attachment,
        configurable: true,
        writable: true,
      });
    }

    // Named the owner once recording is in place, never before.
    attachment.owner = this;
    this.ownedPrismaClients.push(attachment);
    const raw = client as Partial<ExplainPrismaClient>;
    if (this.explainer && typeof raw.$queryRawUnsafe === 'function') {
      this.explainable.push(this.explainer.registerPrismaClient(raw as ExplainPrismaClient));
    }

    if (client.$use) return 'middleware';

    // A client emits `query` events only when `logQueries` is `true`, which
    // it is when it was built with a query log option. Measured on
    // @prisma/client 6.19.3 and 7.10.1: `undefined` with no `log` option,
    // `false` with other levels, no event either way. An engine configuration
    // that is not an object is not evidence of anything, so it is not reported.
    const engineConfig = (client as { _engineConfig?: unknown })._engineConfig;
    if (typeof engineConfig !== 'object' || engineConfig === null) return 'events';
    const { logQueries, compilerWasm } = engineConfig as {
      logQueries?: unknown;
      compilerWasm?: unknown;
    };
    if (logQueries !== true) return 'events-unlogged';

    // `compilerWasm` is set on a client that runs Prisma's TypeScript query
    // compiler — Prisma 7, and Prisma 6 with `engineType = "client"` —
    // and absent on the Rust query engine, 6's default. The Rust engine raises
    // its query events from native code, outside the async context of the
    // call that ran them: measured on 6.19.3, none of eight events kept the
    // request's; on 7.10.1 and on 6.19.3 with the client engine all eight did.
    return compilerWasm ? 'events' : 'events-outside-requests';
  }

  private countPrismaClient(outcome: PrismaAttached): void {
    if (outcome === 'events-unlogged') this.attached.unloggedPrismaClients += 1;
    else if (outcome === 'middleware' || outcome === 'events') this.attached.prismaClients += 1;
    else if (outcome === 'events-outside-requests') {
      this.attached.prismaClients += 1;
      this.attached.prismaClientsOutsideRequests += 1;
    }
  }

  /** Installed once per client; records through whichever watcher owns it at the time. */
  private installPrismaRecording(client: PrismaClient, attachment: PrismaAttachment): void {
    const dialect = prismaDialectOf(client);
    const record = (data: QueryData): void =>
      attachment.owner?.handleQuery(dialect ? { ...data, dialect } : data);

    if (client.$use) {
      this.attachPrismaMiddleware(client.$use.bind(client), record);
      return;
    }

    client.$on?.('query', (event: PrismaQueryEvent) => {
      record({
        query: event.query,
        parameters: parseQueryParams(event.params),
        duration: Number(event.duration) || 0,
        source: 'prisma',
        success: true,
      });
    });

    // A failed operation. The `query` event carries no outcome — Prisma 7
    // emits none for a statement that fails, 6.14+ one like any other — so
    // the failure is read from the `error` log event, which every client with
    // a log emitter sends for each failed operation, naming it in `target`
    // (measured on 6.19.3 and 7.10.1; Prisma's own listener is already on
    // it, so adding one changes nothing). It cannot be tied to the SQL the
    // operation ran, so it is its own entry, under the operation's name.
    client.$on?.('error', (event: PrismaLogEvent) => {
      if (!event || typeof event.target !== 'string') return;
      record({
        query: event.target,
        duration: 0,
        source: 'prisma',
        success: false,
        error: new Error(String(event.message ?? '')),
      });
    });
  }

  private attachPrismaMiddleware(
    use: NonNullable<PrismaClient['$use']>,
    record: (data: QueryData) => void,
  ): void {
    use(
      async (
        params: PrismaMiddlewareParams,
        next: (params: PrismaMiddlewareParams) => Promise<unknown>,
      ) => {
        const start = Date.now();
        try {
          const result = await next(params);
          record({
            query: `${params.model ?? 'unknown'}.${params.action}`,
            parameters: params.args ? [params.args] : undefined,
            duration: Date.now() - start,
            source: 'prisma',
            success: true,
          });
          return result;
        } catch (error) {
          record({
            query: `${params.model ?? 'unknown'}.${params.action}`,
            parameters: params.args ? [params.args] : undefined,
            duration: Date.now() - start,
            source: 'prisma',
            success: false,
            error,
          });
          throw error;
        }
      },
    );
  }

  /**
   * Whether a configured pattern covers this query.
   *
   * `lastIndex` is reset first. A `RegExp` carrying `g` or `y` remembers where
   * its last match ended, and `test` resumes from there — so
   * `ignorePatterns: [/health/g]` ignored every *other* health check and
   * recorded the ones in between. The flag is one character and the failure is
   * invisible: the list is a user's, written however they write regular
   * expressions elsewhere.
   */
  private isIgnored(query: string): boolean {
    const patterns = this.config.ignorePatterns;
    if (!patterns?.length) {
      return false;
    }

    return patterns.some((pattern) => {
      pattern.lastIndex = 0;
      return pattern.test(query);
    });
  }

  private handleQuery(data: QueryData): void {
    // NestLens's own statements — a query plan's — are not the application's.
    if (isUnrecorded() || this.explainer?.isOwnStatement(data.query)) return;
    if (this.isIgnored(data.query)) {
      return;
    }
    const slowThreshold = this.config.slowThreshold ?? 100;
    const isSlow = data.duration > slowThreshold;

    // Without its parameters a query keeps no value in the two other places
    // one reaches it: the statement's own literals, and the value a failure
    // quotes. With them — development — both stay as they ran.
    const sanitised =
      this.recordsParameters || data.source === 'mongodb'
        ? undefined
        : cachedRemoveSqlLiterals(data.query, data.dialect);
    const redact = this.recordsParameters
      ? undefined
      : (line: string) => redactErrorValues(line, this.maskReplacement);

    const payload: QueryEntry['payload'] = {
      query: this.formatQuery(sanitised?.text ?? data.query),
      ...(this.recordsParameters ? { parameters: this.parametersOf(data) } : {}),
      ...(sanitised?.removed ? { literalsRemoved: true } : {}),
      duration: data.duration,
      slow: isSlow,
      source: data.source,
      connection: data.connection,
      ...(data.success === false ? { error: errorSummary(data.error, data.source, redact) } : {}),
      ...copyOf(this.parametersKeptOut),
    };

    // The N+1 finding names the statement on the request's entry, so it is
    // read from the same sanitised text where parameters are not recorded.
    const onSaved = this.countRepeat(data, sanitised?.text ?? data.query);
    if (onSaved) this.collector.collect('query', payload, data.requestId, onSaved);
    else this.collector.collect('query', payload, data.requestId);
  }

  /**
   * Counts a statement run inside a request towards N+1 detection, and says
   * what to call once its entry is saved. A failed one is not counted: Prisma
   * records a failure as an entry of its own beside the statement's.
   */
  private countRepeat(data: QueryData, statement: string): ((entryId: number) => void) | undefined {
    if (!this.nPlusOne?.enabled || data.success === false) return undefined;

    const requestId = data.requestId ?? currentRequestId();
    if (!requestId) return undefined;

    // A MongoDB command is recorded as its shape, values already taken out:
    // that shape is its fingerprint, and the SQL reading would misread a
    // field name such as `a--b` as a comment.
    const fingerprint = data.source === 'mongodb' ? data.query : cachedSqlFingerprint(statement);
    if (
      data.source === 'mongodb'
        ? NOT_A_MONGODB_QUERY.test(fingerprint)
        : TRANSACTION_CONTROL.test(fingerprint)
    ) {
      return undefined;
    }

    return this.nPlusOne.observe(requestId, fingerprint, data.duration);
  }

  /**
   * The parameters as they are recorded.
   *
   * Parameters are positional, so the collector's masking, which goes by
   * name, could not reach any of them — `INSERT INTO "user" ("email",
   * "password") VALUES ($1, $2)` stored the hash beside the address. The
   * statement names the column beside most placeholders, and a value bound to
   * a column a masking term covers is masked. One no column is read beside —
   * `crypt($1, …)`, `lower(password) = $1`, `data->>'password' = $1` — is
   * masked whenever the statement mentions a name a term covers, as is every
   * value of such a statement that could not be read: what could not be
   * analysed is not recorded in the clear next to a sensitive name. Every
   * value of a statement on a table a term covers is masked, whatever its
   * column is called. A
   * statement naming nothing sensitive keeps its values. A MongoDB command
   * document and a Prisma middleware's arguments have names of their own,
   * which the collector masks.
   */
  private parametersOf(data: QueryData): unknown[] | undefined {
    const { parameters } = data;
    if (data.source === 'mongodb' || !Array.isArray(parameters) || parameters.length === 0) {
      return parameters;
    }

    const read = cachedParameterColumns(data.query);
    // An operation name, `User.create`, has no placeholders to bind.
    if (read.complete && read.placeholders === 0) return parameters;

    // A table a term covers holds secrets under any column name — a reset
    // code in `"password_resets"."code"` — so every value of it is masked.
    if (read.tables.some(this.isSensitiveColumn)) return parameters.map(() => this.maskReplacement);

    const sensitiveStatement = read.names.some(this.isSensitiveColumn);
    if (!sensitiveStatement && read.columns.size === 0) return parameters;

    return parameters.map((value, index) => {
      const columns = read.columns.get(index);
      const masked = columns ? columns.some(this.isSensitiveColumn) : sensitiveStatement;
      return masked ? this.maskReplacement : value;
    });
  }

  private formatQuery(query: string): string {
    return query.replace(/\s+/g, ' ').trim();
  }
}
