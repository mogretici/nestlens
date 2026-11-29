import { CursorPaginationParams, StoredEntry } from '../../types';
import { N_PLUS_ONE_TAG } from '../n-plus-one-tag';

/**
 * Whether `haystack` contains `needle`, ignoring case.
 *
 * The SQLite backend answers these filters with `LIKE`, which ignores case for
 * ASCII; these two answered with `includes`, which does not. So a filter for
 * `typeerror` found the `TypeError` on SQLite and nothing on the others, and a
 * path filter for `/ORDERS` matched `/Orders/42` on one backend only.
 *
 * Case-insensitive is also the behaviour to converge on rather than away from:
 * `search` has always worked this way, and a reader typing into a filter box is
 * not thinking about capitalisation.
 */
const containsIgnoringCase = (haystack: unknown, needle: string): boolean =>
  typeof haystack === 'string' && haystack.toLowerCase().includes(needle.toLowerCase());

/**
 * Whether a path matches a filter pattern.
 *
 * `*` is a wildcard and everything else is literal — the semantics the SQLite
 * backend has always had, since it answers this with `LIKE`. A pattern with no
 * wildcard matches anywhere in the path; one with a wildcard has to match the
 * whole path, so `/item*` means "starts with /item" rather than "contains it".
 *
 * The previous implementation passed the pattern straight to `new RegExp`,
 * which made every regular-expression character live:
 *
 *     paths: ['[']        -> SyntaxError, and the request failed
 *     paths: ['/a.b']     -> also matched /axb
 *     paths: ['(a+)+$']   -> a pattern an attacker chooses, run against
 *                            every entry
 *
 * A dashboard filter is text a reader typed, not a program. Escaping first
 * leaves `*` as the one character that means anything else, and nothing in the
 * result can backtrack catastrophically: the alternations are gone and only
 * `.*` remains.
 */
const matchesPathPattern = (path: string, pattern: string): boolean => {
  const target = path.toLowerCase();
  const wanted = pattern.toLowerCase();

  if (!wanted.includes('*')) {
    return target.includes(wanted);
  }

  return patternFor(wanted).test(target);
};

/**
 * How many compiled patterns are kept.
 *
 * This ran `new RegExp` for every entry it tested, and a filtered walk tests
 * every entry in the store against every pattern the query carries — a hundred
 * of them, by the same limit that bounds every other filter array:
 *
 * ```text
 * 100 patterns, 10,000 entries  ->  1,000,000 compilations, 2,749ms
 * ```
 *
 * all of it on the event loop of the application being watched, from one
 * query string. Compiled once each instead: the same query is 9ms.
 *
 * Bounded because the keys are text a caller sends, and cleared rather than
 * evicted one by one — a filter's patterns are used together, so keeping the
 * oldest few of a previous query buys nothing.
 */
const PATTERN_MEMO_LIMIT = 256;
const patterns = new Map<string, RegExp>();

const patternFor = (wanted: string): RegExp => {
  const known = patterns.get(wanted);
  if (known) return known;

  const escaped = wanted.replace(/[.+?^${}()|[\]\\]/g, '\\$&');
  const compiled = new RegExp(`^${escaped.replace(/\*/g, '.*')}$`);

  if (patterns.size >= PATTERN_MEMO_LIMIT) patterns.clear();
  patterns.set(wanted, compiled);

  return compiled;
};

/**
 * Whether a stored entry satisfies a set of dashboard filters.
 *
 * One implementation on purpose. MemoryStorage and RedisStorage each filter in
 * JavaScript over hydrated entries, and each used to carry its own copy of
 * these rules — the Redis copy said "apply the same filter logic as
 * MemoryStorage" while implementing nine of the forty-four. Filtering by
 * method, path, status, IP or tag on Redis did nothing at all: the badge click
 * changed the URL and the list came back untouched, with no error to notice.
 *
 * Tags are read from the entry rather than from a storage's own index, so both
 * callers hydrate before filtering and the rules stay independent of where the
 * entries came from.
 */
/**
 * Whether a filter object asks for anything.
 *
 * A dashboard sends the whole shape whether or not the reader narrowed
 * anything, so `filters !== undefined` is not the question — every key being
 * empty is. Storages that walk their entries to answer a filtered page need to
 * know which of the two they are being asked for: one is proportional to the
 * page, the other to the store.
 */
export const hasFilters = (filters: CursorPaginationParams['filters']): boolean => {
  if (!filters) return false;

  return Object.values(filters).some((value) => {
    if (value === undefined || value === null) return false;
    if (Array.isArray(value)) return value.length > 0;
    if (typeof value === 'string') return value.length > 0;
    return true;
  });
};

export const matchesEntryFilters = (
  entry: StoredEntry,
  filters: CursorPaginationParams['filters'],
): boolean => {
  if (!filters) return true;

  const payload = entry.payload as Record<string, unknown>;

  // The window. Compared as text, which is what `createdAt` is and what the
  // parameter is: a fixed-width UTC instant whose lexical order is its
  // chronological order. See `migrateTimestampFormat`.
  if (filters.from && entry.createdAt < filters.from) return false;
  if (filters.to && entry.createdAt > filters.to) return false;

  if (filters.requestId && entry.requestId !== filters.requestId) return false;
  if (filters.traceId && payload.traceId !== filters.traceId) return false;

  // How long it took. An entry that measures nothing — a log line, a cache
  // read that records no duration — cannot satisfy a bound on one, so asking
  // for a duration excludes it rather than letting it through unexamined.
  if (filters.minDuration !== undefined || filters.maxDuration !== undefined) {
    const duration = payload.duration;

    if (typeof duration !== 'number') return false;
    if (filters.minDuration !== undefined && duration < filters.minDuration) return false;
    if (filters.maxDuration !== undefined && duration > filters.maxDuration) return false;
  }

  // Log filters
  if (filters.levels?.length && entry.type === 'log') {
    if (!filters.levels.includes(payload.level as string)) return false;
  }
  if (filters.contexts?.length && entry.type === 'log') {
    if (!filters.contexts.includes(payload.context as string)) return false;
  }

  // Query filters
  if (filters.queryTypes?.length && entry.type === 'query') {
    const query = (payload.query as string) || '';
    if (!filters.queryTypes.some((qt) => query.toUpperCase().startsWith(qt))) return false;
  }
  if (filters.sources?.length) {
    if (!filters.sources.includes(payload.source as string)) return false;
  }
  if (filters.slow !== undefined && entry.type === 'query') {
    if (payload.slow !== filters.slow) return false;
  }

  // Exception filters
  if (filters.names?.length && entry.type === 'exception') {
    const name = payload.name as string;
    if (!filters.names.some((n) => containsIgnoringCase(name, n))) return false;
  }
  if (filters.resolved !== undefined) {
    const isResolved = !!entry.resolvedAt;
    if (isResolved !== filters.resolved) return false;
  }

  // Request filters
  if (filters.methods?.length) {
    const method = (payload.method as string) || (payload.request as { method?: string })?.method;
    if (!method || !filters.methods.includes(method)) return false;
  }
  if (filters.paths?.length) {
    const path = (payload.path as string) || (payload.request as { url?: string })?.url || '';
    if (!filters.paths.some((p) => matchesPathPattern(path, p))) return false;
  }
  if (filters.statuses?.length) {
    const status = payload.statusCode as number | undefined;
    const hasErr = filters.statuses.includes('ERR');
    const numericStatuses = filters.statuses.filter((s): s is number => s !== 'ERR');

    if (status === undefined || status === null) {
      if (!hasErr) return false;
    } else {
      if (!numericStatuses.includes(status)) return false;
    }
  }
  if (filters.hostnames?.length) {
    const host =
      (payload.headers as { host?: string; Host?: string })?.host ||
      (payload.headers as { host?: string; Host?: string })?.Host ||
      (payload.hostname as string);
    if (!filters.hostnames.some((h) => containsIgnoringCase(host, h))) return false;
  }
  if (filters.controllers?.length) {
    if (!filters.controllers.includes(payload.controllerAction as string)) return false;
  }
  if (filters.ips?.length) {
    if (!filters.ips.includes(payload.ip as string)) return false;
  }

  // Event filters
  if (filters.eventNames?.length && entry.type === 'event') {
    const name = payload.name as string;
    if (!filters.eventNames.some((n) => containsIgnoringCase(name, n))) return false;
  }

  // Schedule filters
  if (filters.scheduleStatuses?.length && entry.type === 'schedule') {
    if (!filters.scheduleStatuses.includes(payload.status as string)) return false;
  }
  if (filters.scheduleNames?.length && entry.type === 'schedule') {
    const name = payload.name as string;
    if (!filters.scheduleNames.some((n) => containsIgnoringCase(name, n))) return false;
  }

  // Job filters
  if (filters.jobStatuses?.length && entry.type === 'job') {
    if (!filters.jobStatuses.includes(payload.status as string)) return false;
  }
  if (filters.jobNames?.length && entry.type === 'job') {
    const name = payload.name as string;
    if (!filters.jobNames.some((n) => containsIgnoringCase(name, n))) return false;
  }
  if (filters.queues?.length && entry.type === 'job') {
    if (!filters.queues.includes(payload.queue as string)) return false;
  }

  // Cache filters
  if (filters.cacheOperations?.length && entry.type === 'cache') {
    if (!filters.cacheOperations.includes(payload.operation as string)) return false;
  }

  // Mail filters
  if (filters.mailStatuses?.length && entry.type === 'mail') {
    if (!filters.mailStatuses.includes(payload.status as string)) return false;
  }

  // Redis filters
  if (filters.redisStatuses?.length && entry.type === 'redis') {
    if (!filters.redisStatuses.includes(payload.status as string)) return false;
  }
  if (filters.redisCommands?.length && entry.type === 'redis') {
    if (!filters.redisCommands.includes(payload.command as string)) return false;
  }

  // Model filters
  if (filters.modelActions?.length && entry.type === 'model') {
    if (!filters.modelActions.includes(payload.action as string)) return false;
  }
  if (filters.entities?.length && entry.type === 'model') {
    if (!filters.entities.includes(payload.entity as string)) return false;
  }
  if (filters.modelSources?.length && entry.type === 'model') {
    if (!filters.modelSources.includes(payload.source as string)) return false;
  }

  // Notification filters
  if (filters.notificationTypes?.length && entry.type === 'notification') {
    if (!filters.notificationTypes.includes(payload.type as string)) return false;
  }
  if (filters.notificationStatuses?.length && entry.type === 'notification') {
    if (!filters.notificationStatuses.includes(payload.status as string)) return false;
  }

  // View filters
  if (filters.viewFormats?.length && entry.type === 'view') {
    if (!filters.viewFormats.includes(payload.format as string)) return false;
  }
  if (filters.viewStatuses?.length && entry.type === 'view') {
    if (!filters.viewStatuses.includes(payload.status as string)) return false;
  }

  // Command filters
  if (filters.commandStatuses?.length && entry.type === 'command') {
    if (!filters.commandStatuses.includes(payload.status as string)) return false;
  }
  if (filters.commandNames?.length && entry.type === 'command') {
    const name = payload.name as string;
    if (!filters.commandNames.some((n) => containsIgnoringCase(name, n))) return false;
  }
  if (filters.commandKinds?.length && entry.type === 'command') {
    // Recorded before there were kinds, by the one bus there was.
    const kind = (payload.kind as string | undefined) ?? 'command';
    if (!filters.commandKinds.includes(kind)) return false;
  }

  // Gate filters
  if (filters.gateNames?.length && entry.type === 'gate') {
    const gate = payload.gate as string;
    if (!filters.gateNames.some((n) => containsIgnoringCase(gate, n))) return false;
  }
  if (filters.gateResults?.length && entry.type === 'gate') {
    const allowed = payload.allowed as boolean;
    const result = allowed ? 'allowed' : 'denied';
    if (!filters.gateResults.includes(result)) return false;
  }

  // Batch filters
  if (filters.batchStatuses?.length && entry.type === 'batch') {
    if (!filters.batchStatuses.includes(payload.status as string)) return false;
  }
  if (filters.batchOperations?.length && entry.type === 'batch') {
    if (!filters.batchOperations.includes(payload.operation as string)) return false;
  }

  // Dump filters
  if (filters.dumpStatuses?.length && entry.type === 'dump') {
    if (!filters.dumpStatuses.includes(payload.status as string)) return false;
  }
  if (filters.dumpOperations?.length && entry.type === 'dump') {
    if (!filters.dumpOperations.includes(payload.operation as string)) return false;
  }
  if (filters.dumpFormats?.length && entry.type === 'dump') {
    if (!filters.dumpFormats.includes(payload.format as string)) return false;
  }

  // GraphQL filters
  if (filters.operationTypes?.length && entry.type === 'graphql') {
    if (!filters.operationTypes.includes(payload.operationType as string)) return false;
  }
  if (filters.operationNames?.length && entry.type === 'graphql') {
    const opName = payload.operationName as string;
    if (!filters.operationNames.some((n) => containsIgnoringCase(opName, n))) return false;
  }
  if (filters.hasErrors !== undefined && entry.type === 'graphql') {
    if (payload.hasErrors !== filters.hasErrors) return false;
  }
  if (filters.hasN1 !== undefined && entry.type === 'graphql') {
    // An operation with no N+1 warnings carries no `potentialN1` at all, and
    // `undefined && ...` is `undefined`, not `false`. Compared against the
    // filter that meant it left `hasN1=false` matching nothing on the two
    // backends that answer here, while SQLite — which answers this in SQL, and
    // does treat a missing array as none — returned the operations. The filter
    // asking for clean operations returned none of them.
    const n1Warnings = payload.potentialN1;
    const hasN1 = Array.isArray(n1Warnings) && n1Warnings.length > 0;
    if (hasN1 !== filters.hasN1) return false;
  }

  // N+1: the tag the query watcher puts on a request and on each run of the
  // statement it found.
  if (filters.nPlusOne !== undefined) {
    const tagged = (entry.tags ?? []).some((tag) => tag.toUpperCase() === N_PLUS_ONE_TAG);
    if (tagged !== filters.nPlusOne) return false;
  }

  // Message filters
  if (filters.messageStatuses?.length && entry.type === 'message') {
    if (!filters.messageStatuses.includes(payload.status as string)) return false;
  }
  if (filters.messageTransports?.length && entry.type === 'message') {
    if (!filters.messageTransports.includes(payload.transport as string)) return false;
  }
  if (filters.messagePatterns?.length && entry.type === 'message') {
    const pattern = payload.pattern as string;
    if (!filters.messagePatterns.some((p) => containsIgnoringCase(pattern, p))) return false;
  }

  // WebSocket filters
  if (filters.websocketStatuses?.length && entry.type === 'websocket') {
    if (!filters.websocketStatuses.includes(payload.status as string)) return false;
  }
  if (filters.websocketEvents?.length && entry.type === 'websocket') {
    const event = payload.event as string;
    if (!filters.websocketEvents.some((e) => containsIgnoringCase(event, e))) return false;
  }
  if (filters.gateways?.length && entry.type === 'websocket') {
    if (!filters.gateways.includes(payload.gateway as string)) return false;
  }

  // Tag filter (case-insensitive)
  if (filters.tags?.length) {
    // Normalize both sides to uppercase for case-insensitive matching
    const entryTags = (entry.tags ?? []).map((t) => t.toUpperCase());
    const normalizedFilterTags = filters.tags.map((t) => t.toUpperCase());
    if (!normalizedFilterTags.some((t) => entryTags.includes(t))) return false;
  }

  // Search filter (matches payload content or entry tags)
  if (filters.search) {
    const term = filters.search.toLowerCase();
    const payloadStr = JSON.stringify(payload).toLowerCase();
    const tagMatch = (entry.tags ?? []).some((t) => t.toLowerCase().includes(term));
    if (!payloadStr.includes(term) && !tagMatch) return false;
  }

  return true;
};
