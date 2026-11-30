import { Inject, Injectable, OnModuleInit, Optional, OnModuleDestroy } from '@nestjs/common';
import { ModuleRef } from '@nestjs/core';
import { CollectorService } from '../core/collector.service';
import { attachHosts } from './host-token';
import { ModelWatcherConfig, NestLensConfig, NESTLENS_CONFIG } from '../nestlens.config';
import { ModelEntry } from '../types';
import { resolveWatcherConfig } from './watcher-config';
import { ReportsWatcherStatus, WatcherStatus, hostWatcherStatus } from './watcher-status';
import { WrappedMethods } from './wrap-method';
import { capturePayload } from './capture-payload';
import { notCaptured } from './not-captured';
import { InternalLogger } from '../core/internal-logger';

/**
 * The TypeORM subscriber surface this watcher touches.
 *
 * typeorm is an optional peer, so its types cannot be imported — these
 * describe the runtime shape. Only `entity` is ever read off an event.
 */
interface EntityEventLike {
  entity?: unknown;
  metadata?: { name?: string };
}

type LoadHook = (entity: unknown, event: EntityEventLike) => void;
type EntityHook = (event: EntityEventLike) => void;

/** The Prisma middleware surface, which Prisma 6.13 and earlier have. */
interface PrismaMiddlewareParams {
  model?: string;
  action?: string;
  args?: { where?: unknown };
}

type PrismaNext = (params: PrismaMiddlewareParams) => Promise<unknown>;

interface PrismaWithMiddleware {
  $use: (
    middleware: (params: PrismaMiddlewareParams, next: PrismaNext) => Promise<unknown>,
  ) => void;
}

/**
 * What a client extension is handed for one operation.
 *
 * Prisma removed `$use` in 6.14.0 — the runtime does not carry it from there —
 * and client extensions are the supported replacement. The shape is the same
 * information under different names: `operation` for `action`, and `query` for
 * `next`.
 */
interface PrismaOperation {
  model?: string;
  operation: string;
  args?: { where?: unknown };
  query: (args: unknown) => Promise<unknown>;
}

interface PrismaWithExtensions {
  $extends: (extension: unknown) => unknown;
}

function hasMiddleware(value: unknown): value is PrismaWithMiddleware {
  return (
    !!value &&
    typeof value === 'object' &&
    typeof (value as PrismaWithMiddleware).$use === 'function'
  );
}

function hasExtensions(value: unknown): value is PrismaWithExtensions {
  return (
    !!value &&
    typeof value === 'object' &&
    typeof (value as PrismaWithExtensions).$extends === 'function'
  );
}

interface EntitySubscriberLike {
  afterLoad?: LoadHook;
  beforeInsert?: EntityHook;
  afterInsert?: EntityHook;
  beforeUpdate?: EntityHook;
  afterUpdate?: EntityHook;
  beforeRemove?: EntityHook;
  afterRemove?: EntityHook;
}

/**
 * Token for injecting TypeORM EntitySubscriber
 */
export const NESTLENS_MODEL_SUBSCRIBER = Symbol('NESTLENS_MODEL_SUBSCRIBER');

/**
 * Sensitive field names that should be masked in data capture
 */
/**
 * How much of an entity is recorded when `captureData` is on.
 *
 * The same 64KB the request watcher gives a body: an ORM result can be a page
 * of rows, and one that is too large is recorded as its size.
 */
const MAX_ENTITY_SIZE = 64 * 1024;

/** An entity as recorded, or the option that kept it out. */
type EntityData = Pick<ModelEntry['payload'], 'data' | 'notCaptured'>;

/**
 * ModelWatcher tracks ORM operations (TypeORM and Prisma) including
 * entity changes, query performance, and data modifications while
 * masking sensitive fields.
 */
@Injectable()
export class ModelWatcher implements OnModuleInit, OnModuleDestroy, ReportsWatcherStatus {
  private readonly logger = new InternalLogger(ModelWatcher.name);
  private readonly config: ModelWatcherConfig;
  /** A watcher for each further host provided under the same token. */
  private siblings: ModelWatcher[] = [];
  /** Gives back the hosts this watcher took; nothing, if it took none. */
  private releaseHosts: () => void = () => undefined;
  private wrapped?: WrappedMethods;
  /** Prisma clients `setupPrismaClient()` installed on. */
  private prismaClients = 0;
  /**
   * When each operation in flight began, oldest first, per entity and action.
   *
   * It used to be a map keyed `insert-${entityName}-${Date.now()}`, and the
   * completion looked its partner up with
   * `Array.from(keys).find(k => k.startsWith(...))`. Two things followed, and
   * the first is not a race — it is what an ordinary batch does:
   *
   * ```text
   * ten inserts of one entity in the same millisecond
   *   tracked   1     the key collided nine times
   *   recorded  1     nine operations vanished
   * ```
   *
   * The second: an operation whose completion never fires — a transaction that
   * rolls back — left its entry behind for good, and every completion allocated
   * an array of every key to search it.
   *
   * A queue per entity and action pairs them first-in-first-out, which is the
   * right answer for operations that are interchangeable except for how long
   * they took, and cannot collide however many are in flight.
   */
  private readonly pending = new Map<string, number[]>();

  constructor(
    private readonly collector: CollectorService,
    @Inject(NESTLENS_CONFIG)
    private readonly nestlensConfig: NestLensConfig,
    @Optional()
    @Inject(NESTLENS_MODEL_SUBSCRIBER)
    private entitySubscriber?: unknown,
    @Optional()
    private readonly moduleRef?: ModuleRef,
  ) {
    const watcherConfig = nestlensConfig.watchers?.model;
    this.config = resolveWatcherConfig(watcherConfig);
  }

  /**
   * How many un-finished operations of one kind are remembered.
   *
   * An operation that never completes — a rolled-back transaction — leaves its
   * start behind, so the queue is bounded and drops the oldest rather than
   * growing. Losing the oldest start costs one duration; not bounding it costs
   * the process.
   */
  private static readonly MAX_PENDING = 1_000;

  private beganAt(action: string, entityName: string): void {
    const key = `${action}:${entityName}`;
    const queue = this.pending.get(key) ?? [];

    if (queue.length >= ModelWatcher.MAX_PENDING) {
      queue.shift();
    }

    queue.push(Date.now());
    this.pending.set(key, queue);
  }

  /** How long the oldest operation of this kind has been running, if any. */
  private endedAfter(action: string, entityName: string): number | undefined {
    const key = `${action}:${entityName}`;
    const queue = this.pending.get(key);
    const startedAt = queue?.shift();

    if (queue?.length === 0) {
      this.pending.delete(key);
    }

    return startedAt === undefined ? undefined : Date.now() - startedAt;
  }

  onModuleInit() {
    if (!this.config.enabled) {
      return;
    }

    const attached = attachHosts({
      injected: this.entitySubscriber,
      moduleRef: this.moduleRef,
      token: NESTLENS_MODEL_SUBSCRIBER,
      logger: this.logger,
      watcher: 'ModelWatcher',
      sibling: (host) => new ModelWatcher(this.collector, this.nestlensConfig, host as never),
    });
    this.entitySubscriber = attached.host as typeof this.entitySubscriber;
    this.siblings = attached.siblings;
    this.releaseHosts = attached.release;

    // Check if entity subscriber was provided
    if (!this.entitySubscriber) {
      this.logger.debug(
        'ModelWatcher: No entity subscriber found. ' +
          'To enable model tracking for TypeORM, inject an EntitySubscriber with the NESTLENS_MODEL_SUBSCRIBER token. ' +
          'For Prisma, use the setupPrismaClient() method manually.',
      );
      return;
    }

    this.setupTypeOrmInterceptors();
  }

  watcherStatus(): WatcherStatus {
    return hostWatcherStatus({
      enabled: this.config.enabled === true,
      page: 'watchers/model',
      section: 'usage-example',
      recording: this.isRecording()
        ? 'Recording the TypeORM entity subscriber or Prisma client it was handed.'
        : undefined,
      unusable: this.entitySubscriber
        ? 'The object provided under NESTLENS_MODEL_SUBSCRIBER has none of the entity subscriber hooks (afterLoad, beforeInsert, afterInsert, …).'
        : undefined,
      missing:
        'No TypeORM entity subscriber is provided under NESTLENS_MODEL_SUBSCRIBER, and setupPrismaClient() has not been called.',
    });
  }

  private isRecording(): boolean {
    return (
      (this.wrapped?.size ?? 0) > 0 ||
      this.prismaClients > 0 ||
      this.siblings.some((sibling) => sibling.isRecording())
    );
  }

  /**
   * Setup TypeORM entity subscriber hooks
   */
  private setupTypeOrmInterceptors(): void {
    const subscriber = this.entitySubscriber as EntitySubscriberLike | undefined;
    if (!subscriber) return;

    this.wrapped = new WrappedMethods(subscriber as unknown as Record<string, unknown>);

    // `afterLoad` is handed the entity as well; the rest take only the event.
    const record: Record<string, (event: EntityEventLike, entity?: unknown) => void> = {
      afterLoad: (event, entity) => this.handleAfterLoad(entity, event),
      beforeInsert: (event) => this.handleBeforeInsert(event),
      afterInsert: (event) => this.handleAfterInsert(event),
      beforeUpdate: (event) => this.handleBeforeUpdate(event),
      afterUpdate: (event) => this.handleAfterUpdate(event),
      beforeRemove: (event) => this.handleBeforeRemove(event),
      afterRemove: (event) => this.handleAfterRemove(event),
    };

    for (const [hook, note] of Object.entries(record)) {
      this.wrapped.replace(hook, (original) => {
        return (...args: unknown[]): unknown => {
          // Recording first used to mean recording *instead*: an entry that
          // could not be built threw out of the subscriber, and the
          // application's own hook never ran. It is the application's hook.
          try {
            const event = (hook === 'afterLoad' ? args[1] : args[0]) as EntityEventLike;
            note(event, args[0]);
          } catch (error) {
            this.logger.debug(`Failed to record a model event: ${error}`);
          }

          return (original as (...a: unknown[]) => unknown)(...args);
        };
      });
    }

    this.logger.log('Model interceptors installed for TypeORM');
  }

  /**
   * Puts the subscriber's hooks back.
   *
   * The subscriber belongs to the application and outlives this module, so
   * without this the host goes on recording through a watcher whose collector
   * is gone — and a process that builds the module more than once against the
   * same subscriber, as tests and `nest start --hmr` do, wraps each round on
   * top of the last.
   */
  onModuleDestroy(): void {
    for (const sibling of this.siblings) sibling.onModuleDestroy();
    this.siblings = [];
    this.releaseHosts();
    this.releaseHosts = () => undefined;

    this.wrapped?.restore();
    this.wrapped = undefined;
  }

  /**
   * Records what a Prisma client runs, and hands back the client to use.
   *
   * Two integrations, because Prisma has had two. `$use` is the middleware API
   * of Prisma 6.13 and earlier; Prisma removed it in 6.14.0 — the runtime does
   * not carry it from there — and client extensions took its place. This watcher
   * knew only the first, so on Prisma 6.14 and 7 the documented setup recorded nothing
   * and said `Invalid Prisma client provided`, blaming a client that was
   * perfectly valid.
   *
   * **Use the client this returns.** A middleware is installed into the client
   * it was given, so there it is the same object; an extension is not — Prisma
   * returns a new client with the extension applied, and queries run through
   * the original are not recorded. Returning it either way makes one line
   * correct on both:
   *
   * ```ts
   * this.prisma = this.modelWatcher.setupPrismaClient(this.prisma);
   * ```
   */
  setupPrismaClient<T>(prismaClient: T): T {
    // Off means off for the manual API too: it is injectable either way.
    if (!this.config.enabled) return prismaClient;

    if (hasMiddleware(prismaClient)) {
      prismaClient.$use(async (params: PrismaMiddlewareParams, next: PrismaNext) =>
        this.recordPrismaOperation(params.model, params.action ?? '', params.args, () =>
          next(params),
        ),
      );

      this.prismaClients += 1;
      this.logger.log('Model interceptors installed for Prisma (middleware)');

      return prismaClient;
    }

    if (hasExtensions(prismaClient)) {
      const watcher = this;

      const extended = prismaClient.$extends({
        query: {
          $allModels: {
            async $allOperations({ model, operation, args, query }: PrismaOperation) {
              return watcher.recordPrismaOperation(model, operation, args, () => query(args));
            },
          },
        },
      }) as T;

      this.prismaClients += 1;
      this.logger.log('Model interceptors installed for Prisma (client extension)');

      return extended;
    }

    // Neither, which is not a Prisma client at all — the message says what was
    // looked for rather than pronouncing on what was passed.
    this.logger.warn(
      'ModelWatcher: the object passed to setupPrismaClient() has neither `$use` (Prisma 6.13 ' +
        'and earlier) nor `$extends` (Prisma 4.16 and later), so nothing is being recorded for it.',
    );

    return prismaClient;
  }

  /**
   * One operation, timed and recorded, whichever integration reported it.
   *
   * The two APIs name the same things differently — `action`/`operation`,
   * `next`/`query` — and everything after that is identical, so it lives here
   * rather than twice.
   */
  private async recordPrismaOperation(
    model: string | undefined,
    operation: string,
    args: { where?: unknown } | undefined,
    run: () => Promise<unknown>,
  ): Promise<unknown> {
    const entity = model || 'unknown';

    if (this.config.ignoreEntities?.includes(entity)) {
      return run();
    }

    const action = this.mapPrismaAction(operation);
    const startTime = Date.now();

    try {
      const result = await run();

      this.collectEntry(
        action,
        entity,
        'prisma',
        Date.now() - startTime,
        Array.isArray(result) ? result.length : result ? 1 : 0,
        this.entityData(result),
        args?.where,
      );

      return result;
    } catch (error) {
      this.collectEntry(
        action,
        entity,
        'prisma',
        Date.now() - startTime,
        0,
        {},
        args?.where,
        error instanceof Error ? error.message : String(error),
      );

      throw error;
    }
  }

  private handleAfterLoad(entity: unknown, event: EntityEventLike): void {
    const entityName = event?.metadata?.name || 'unknown';

    // Skip if entity should be ignored
    if (this.config.ignoreEntities?.includes(entityName)) {
      return;
    }

    this.collectEntry(
      'find',
      entityName,
      'typeorm',
      0, // Duration not available for afterLoad
      1,
    );
  }

  private handleBeforeInsert(event: EntityEventLike): void {
    this.beganAt('insert', event?.metadata?.name || 'unknown');
  }

  private handleAfterInsert(event: EntityEventLike): void {
    const entityName = event?.metadata?.name || 'unknown';
    const duration = this.endedAfter('insert', entityName);

    // Nothing began: the watcher attached between the two halves.
    if (duration === undefined) return;

    // Skip if entity should be ignored
    if (this.config.ignoreEntities?.includes(entityName)) {
      return;
    }

    this.collectEntry('create', entityName, 'typeorm', duration, 1, this.entityData(event.entity));
  }

  private handleBeforeUpdate(event: EntityEventLike): void {
    this.beganAt('update', event?.metadata?.name || 'unknown');
  }

  private handleAfterUpdate(event: EntityEventLike): void {
    const entityName = event?.metadata?.name || 'unknown';
    const duration = this.endedAfter('update', entityName);

    // Nothing began: the watcher attached between the two halves.
    if (duration === undefined) return;

    // Skip if entity should be ignored
    if (this.config.ignoreEntities?.includes(entityName)) {
      return;
    }

    this.collectEntry('update', entityName, 'typeorm', duration, 1, this.entityData(event.entity));
  }

  private handleBeforeRemove(event: EntityEventLike): void {
    this.beganAt('remove', event?.metadata?.name || 'unknown');
  }

  private handleAfterRemove(event: EntityEventLike): void {
    const entityName = event?.metadata?.name || 'unknown';
    const duration = this.endedAfter('remove', entityName);

    // Nothing began: the watcher attached between the two halves.
    if (duration === undefined) return;

    // Skip if entity should be ignored
    if (this.config.ignoreEntities?.includes(entityName)) {
      return;
    }

    this.collectEntry('delete', entityName, 'typeorm', duration, 1);
  }

  private collectEntry(
    action: 'find' | 'create' | 'update' | 'delete' | 'save',
    entity: string,
    source: 'typeorm' | 'prisma',
    duration: number,
    recordCount?: number,
    content: EntityData = {},
    where?: unknown,
    error?: string,
  ): void {
    const payload: ModelEntry['payload'] = {
      action,
      entity,
      source,
      duration,
      recordCount,
      ...content,
      where: this.captureWhere(where),
      error,
    };

    this.collector.collect('model', payload);
  }

  /**
   * Map Prisma action names to standard action names
   */
  private mapPrismaAction(action: string): 'find' | 'create' | 'update' | 'delete' | 'save' {
    const actionMap: Record<string, 'find' | 'create' | 'update' | 'delete' | 'save'> = {
      findUnique: 'find',
      findFirst: 'find',
      findMany: 'find',
      create: 'create',
      createMany: 'create',
      update: 'update',
      updateMany: 'update',
      upsert: 'save',
      delete: 'delete',
      deleteMany: 'delete',
    };

    return actionMap[action] || 'find';
  }

  /** The entity an insert, an update or a Prisma call produced, or the option that kept it out. */
  private entityData(entity: unknown): EntityData {
    return this.config.captureData
      ? { data: this.captureEntity(entity) }
      : notCaptured({ field: 'data', option: 'watchers.model.captureData', on: false });
  }

  /**
   * An entity as it is recorded.
   *
   * This used to walk the entity itself, masking by field name, with no bound
   * on depth and no memory of where it had been — so an entity with a relation
   * pointing back at its parent, which is what a bidirectional mapping is,
   * ended in `RangeError: Maximum call stack size exceeded`. Thrown from
   * inside TypeORM's subscriber, that reached the application's own `save()`:
   * enabling `captureData` broke the query it was meant to describe.
   *
   * The collector masks every payload it is given — by the same field names,
   * and with a cycle, a depth and a walk bound behind them — so this only has
   * to decide how much of the entity is worth keeping.
   */
  private captureEntity(data: unknown): unknown {
    return capturePayload(data, MAX_ENTITY_SIZE);
  }

  /**
   * Capture where conditions with size limits
   */
  private captureWhere(where: unknown): unknown {
    return where ? capturePayload(where, 1024) : undefined;
  }
}
