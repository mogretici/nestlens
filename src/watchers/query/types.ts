/**
 * Type definitions for optional ORM dependencies.
 * These interfaces describe the minimum contract we need from each ORM
 * without requiring the actual packages to be installed.
 */

// ---------------------------------------------------------------------------
// TypeORM types (compatible with TypeORM 0.3.x public API)
// ---------------------------------------------------------------------------

/**
 * Subset of TypeORM DataSource that the watcher needs to interact with.
 * The watcher attaches an EntitySubscriber for the success path and wraps
 * the logger for the error path; nothing else is touched.
 */
export interface TypeORMDataSourceLike {
  isInitialized?: boolean;
  options?: { name?: string; type?: string };
  subscribers?: unknown[];
  logger?: TypeORMLoggerLike;
}

/**
 * Event payload TypeORM passes to EntitySubscriberInterface.afterQuery.
 * Source: typeorm/src/subscriber/event/QueryEvent.ts
 */
export interface TypeORMQueryEvent {
  query: string;
  parameters?: unknown[];
  executionTime?: number;
  success?: boolean;
  error?: unknown;
  rawResults?: unknown;
  connection?: { name?: string };
  queryRunner?: unknown;
}

/**
 * Subset of TypeORM Logger interface used by the watcher.
 * Source: typeorm/src/logger/Logger.ts
 */
export interface TypeORMLoggerLike {
  logQuery?(query: string, parameters?: unknown[], queryRunner?: unknown): void;
  logQuerySlow?(time: number, query: string, parameters?: unknown[], queryRunner?: unknown): void;
  logQueryError?(
    error: string | Error,
    query: string,
    parameters?: unknown[],
    queryRunner?: unknown,
  ): void;
  logSchemaBuild?(message: string, queryRunner?: unknown): void;
  logMigration?(message: string, queryRunner?: unknown): void;
  log?(level: 'log' | 'info' | 'warn', message: unknown, queryRunner?: unknown): void;
}

/**
 * Structural check for a TypeORM DataSource instance discovered via NestJS DI.
 * We don't `instanceof DataSource` because typeorm is an optional peer dep
 * and may not be loadable at type-check time.
 */
export function isLikelyTypeORMDataSource(obj: unknown): obj is TypeORMDataSourceLike {
  if (!obj || typeof obj !== 'object') return false;
  const candidate = obj as Record<string, unknown>;
  // DataSource carries `subscribers: Array` and `options: { type }` at minimum.
  // Checking constructor name avoids matching unrelated objects with similar shape.
  const ctorName = (candidate.constructor as { name?: string } | undefined)?.name;
  if (ctorName !== 'DataSource' && ctorName !== 'Connection') return false;
  return Array.isArray(candidate.subscribers) && typeof candidate.options === 'object';
}

// ---------------------------------------------------------------------------
// Prisma types (unchanged)
// ---------------------------------------------------------------------------

export interface PrismaClient {
  $on?: PrismaOnFn;
  $use?: PrismaUseFn;
}

export type PrismaOnFn = {
  (event: 'query', callback: (event: PrismaQueryEvent) => void): void;
  (event: 'error', callback: (event: PrismaLogEvent) => void): void;
};

/** What a client's `error` log event carries: the failed operation, and its message. */
export interface PrismaLogEvent {
  message: string;
  target: string;
  timestamp?: Date;
}

export type PrismaUseFn = (middleware: PrismaMiddleware) => void;

export type PrismaMiddleware = (
  params: PrismaMiddlewareParams,
  next: (params: PrismaMiddlewareParams) => Promise<unknown>,
) => Promise<unknown>;

export interface PrismaQueryEvent {
  query: string;
  params: string;
  duration: number;
  target: string;
}

export interface PrismaMiddlewareParams {
  model?: string;
  action: string;
  args: unknown;
  dataPath: string[];
  runInTransaction: boolean;
}

const hasClientApi = (candidate: Record<string, unknown>): boolean =>
  typeof candidate.$on === 'function' || typeof candidate.$use === 'function';

/**
 * The client that records a Prisma client's queries: the client itself, or,
 * for one built with `$extends`, the client it was built from.
 *
 * An extended client hides `$on` and `$use` (they read `undefined`), so it
 * was not recognised at all, and an application that registers
 * `base.$extends(a).$extends(b)` — from a service whose constructor returns
 * it, say — recorded nothing. Every extended client of Prisma 6.19.3 and
 * 7.10.1 reaches its original client as `_originalClient` — the same object
 * at every level of the chain, and from the base too — which shares the
 * engine, so its `query` and `error` events carry the extended client's
 * queries (measured). The base client resolves to it as well, so a base and
 * its extensions held by different providers are one client, recorded once.
 * Followed a bounded number of steps; anything else is not a client.
 */
export function prismaBaseOf(obj: unknown): PrismaClient | undefined {
  let candidate: unknown = obj;
  for (let step = 0; step < 8; step += 1) {
    if (!candidate || typeof candidate !== 'object') return undefined;
    const record = candidate as Record<string, unknown>;
    let original: unknown;
    try {
      original = record._originalClient;
      // The original client, where there is one: a base client and every
      // extension of it then resolve to the same object, and are one client.
      if (
        original !== candidate &&
        original &&
        typeof original === 'object' &&
        hasClientApi(original as Record<string, unknown>)
      ) {
        return original as PrismaClient;
      }
      if (hasClientApi(record)) return candidate as PrismaClient;
      if (typeof record.$extends !== 'function') return undefined;
    } catch {
      return undefined;
    }
    if (original === candidate) return undefined;
    candidate = original;
  }
  return undefined;
}

export function isPrismaClient(obj: unknown): obj is PrismaClient {
  return prismaBaseOf(obj) !== undefined;
}
