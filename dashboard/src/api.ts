import {
  ApiResponse,
  Entry,
  EntryType,
  Stats,
  CursorPaginatedResponse,
  PruningStatus,
  StorageStats,
  CheckNewResponse,
  WatcherStatusReport,
  ReplayDraft,
  ReplayResult,
  ReplayStatus,
} from './types';
import { nestlensUrl } from './basePath';

// The API sits under the configured mount point, behind the `__nestlens__`
// prefix that keeps it from colliding with the dashboard's own SPA routes.
const API_BASE = nestlensUrl('/api');

/**
 * An entry the store no longer has.
 *
 * Pruning deletes by age and every store evicts by size, so an entry can go
 * while the page listing it is still open. Distinguished from any other
 * failure because there is something sensible to do about it — say it is gone
 * and stop showing it — where a 500 only means try again.
 */
export class EntryGoneError extends Error {
  constructor() {
    super('This entry is no longer stored');
    this.name = 'EntryGoneError';
  }
}

async function fetchApi<T>(endpoint: string, options?: RequestInit): Promise<T> {
  const response = await fetch(`${API_BASE}${endpoint}`, options);
  if (!response.ok) {
    if (response.status === 404) {
      throw new EntryGoneError();
    }

    throw new Error(`API error: ${response.status}`);
  }
  return response.json();
}

/** A recorded query's plan, as `GET queries/:id/explain` answers it. */
export interface QueryPlan {
  entryId?: number;
  database: 'postgres' | 'mysql' | 'mariadb' | 'sqlite';
  statement: string;
  format: 'json' | 'text';
  plan: string;
  generic: boolean;
  truncated: boolean;
  note?: string;
}

/**
 * Asks the database for a recorded query's plan.
 *
 * A refusal is an answer, not a failure: the API says why — not a SELECT,
 * masked parameters, off in production — and the reader needs those words.
 */
export async function explainQuery(
  id: number,
): Promise<{ ok: true; result: QueryPlan } | { ok: false; message: string }> {
  const response = await fetch(`${API_BASE}/queries/${id}/explain`);
  const body = (await response.json().catch(() => undefined)) as
    | { data?: QueryPlan; error?: { message?: string } }
    | undefined;

  if (response.ok && body?.data) return { ok: true, result: body.data };
  return { ok: false, message: body?.error?.message ?? `API error: ${response.status}` };
}

export async function getEntry(id: number): Promise<ApiResponse<Entry>> {
  return fetchApi(`/entries/${id}`);
}

export async function getStats(): Promise<ApiResponse<Stats>> {
  return fetchApi('/stats');
}

/**
 * Deletes every entry, or says why it could not.
 *
 * This read the body without looking at the status, so a refusal — a guard
 * that did not recognise the caller, a storage that could not answer — came
 * back as an ordinary value and the dashboard reported *All entries cleared*
 * over a list that still had everything in it.
 */
export async function clearEntries(
  type?: EntryType,
): Promise<{ success: boolean; message: string; deleted: number }> {
  const query = type ? `?type=${encodeURIComponent(type)}` : '';
  const response = await fetch(`${API_BASE}/entries${query}`, { method: 'DELETE' });
  if (!response.ok) {
    throw new Error(`API error: ${response.status}`);
  }

  const body = (await response.json()) as ApiResponse<{ deleted?: number }> & {
    success?: boolean;
    message?: string;
  };
  if (body.success === false) {
    throw new Error(body.error ?? 'The request was refused');
  }

  const deleted = body.data?.deleted ?? 0;

  return {
    success: true,
    // What happened, from the server, rather than what was assumed here.
    message: body.message ?? `Cleared ${deleted} entries`,
    deleted,
  };
}

/**
 * Filter parameters for cursor-based pagination
 */
export interface CursorFilters {
  // Logs
  levels?: string[];
  contexts?: string[];
  // Queries
  queryTypes?: string[];
  sources?: string[];
  slow?: boolean;
  // Exceptions & Events
  names?: string[];
  methods?: string[];
  paths?: string[];
  resolved?: boolean;
  // Requests & HTTP Client (ERR = no status code)
  statuses?: (number | 'ERR')[];
  hostnames?: string[];
  controllers?: string[];
  ips?: string[];
  // Events
  eventNames?: string[];
  // Schedule
  scheduleStatuses?: string[];
  scheduleNames?: string[];
  // Jobs
  jobStatuses?: string[];
  jobNames?: string[];
  queues?: string[];
  // Cache
  cacheOperations?: string[];
  // Mail
  mailStatuses?: string[];
  // Redis
  redisStatuses?: string[];
  redisCommands?: string[];
  // Model
  modelActions?: string[];
  entities?: string[];
  modelSources?: string[];
  // Notification
  notificationTypes?: string[];
  notificationStatuses?: string[];
  // View
  viewFormats?: string[];
  viewStatuses?: string[];
  // Command
  commandStatuses?: string[];
  commandNames?: string[];
  commandKinds?: string[];
  // Gate
  gateNames?: string[];
  gateResults?: string[];
  // Batch
  batchStatuses?: string[];
  batchOperations?: string[];
  // Dump
  dumpStatuses?: string[];
  dumpOperations?: string[];
  dumpFormats?: string[];
  // GraphQL
  operationTypes?: string[];
  operationNames?: string[];
  hasErrors?: boolean;
  hasN1?: boolean;
  /** Requests and queries tagged N+1 by the query watcher. */
  nPlusOne?: boolean;
  // Message
  messageStatuses?: string[];
  messageTransports?: string[];
  messagePatterns?: string[];
  // WebSocket
  websocketStatuses?: string[];
  websocketEvents?: string[];
  gateways?: string[];
  // Common
  /** Everything one request produced. */
  requestId?: string;
  /** Everything recorded inside one OpenTelemetry trace. */
  traceId?: string;
  tags?: string[];
  search?: string;
  /** ISO 8601 instant; only entries recorded at or after it. */
  from?: string;
  /** ISO 8601 instant; only entries recorded at or before it. */
  to?: string;
  /** Milliseconds; only entries that took at least this long. */
  minDuration?: number;
  /** Milliseconds; only entries that took at most this long. */
  maxDuration?: number;
}

/**
 * Cursor-based pagination API functions
 */
export async function getEntriesWithCursor(params: {
  type?: EntryType;
  limit?: number;
  beforeSequence?: number;
  afterSequence?: number;
  filters?: CursorFilters;
}): Promise<CursorPaginatedResponse<Entry>> {
  const searchParams = new URLSearchParams();
  if (params.type) searchParams.set('type', params.type);
  if (params.limit) searchParams.set('limit', params.limit.toString());
  if (params.beforeSequence !== undefined) {
    searchParams.set('beforeSequence', params.beforeSequence.toString());
  }
  if (params.afterSequence !== undefined) {
    searchParams.set('afterSequence', params.afterSequence.toString());
  }

  // Add filter parameters
  if (params.filters) {
    const f = params.filters;
    if (f.levels && f.levels.length > 0) searchParams.set('levels', f.levels.join(','));
    if (f.contexts && f.contexts.length > 0) searchParams.set('contexts', f.contexts.join(','));
    if (f.queryTypes && f.queryTypes.length > 0) searchParams.set('queryTypes', f.queryTypes.join(','));
    if (f.sources && f.sources.length > 0) searchParams.set('sources', f.sources.join(','));
    if (f.slow !== undefined) searchParams.set('slow', f.slow.toString());
    if (f.names && f.names.length > 0) searchParams.set('names', f.names.join(','));
    if (f.methods && f.methods.length > 0) searchParams.set('methods', f.methods.join(','));
    if (f.paths && f.paths.length > 0) searchParams.set('paths', f.paths.join(','));
    if (f.resolved !== undefined) searchParams.set('resolved', f.resolved.toString());
    if (f.statuses && f.statuses.length > 0) searchParams.set('statuses', f.statuses.join(','));
    if (f.hostnames && f.hostnames.length > 0) searchParams.set('hostnames', f.hostnames.join(','));
    if (f.controllers && f.controllers.length > 0) searchParams.set('controllers', f.controllers.join(','));
    if (f.ips && f.ips.length > 0) searchParams.set('ips', f.ips.join(','));
    if (f.eventNames && f.eventNames.length > 0) searchParams.set('eventNames', f.eventNames.join(','));
    if (f.scheduleStatuses && f.scheduleStatuses.length > 0) searchParams.set('scheduleStatuses', f.scheduleStatuses.join(','));
    if (f.scheduleNames && f.scheduleNames.length > 0) searchParams.set('scheduleNames', f.scheduleNames.join(','));
    if (f.jobStatuses && f.jobStatuses.length > 0) searchParams.set('jobStatuses', f.jobStatuses.join(','));
    if (f.jobNames && f.jobNames.length > 0) searchParams.set('jobNames', f.jobNames.join(','));
    if (f.queues && f.queues.length > 0) searchParams.set('queues', f.queues.join(','));
    if (f.cacheOperations && f.cacheOperations.length > 0) searchParams.set('cacheOperations', f.cacheOperations.join(','));
    if (f.mailStatuses && f.mailStatuses.length > 0) searchParams.set('mailStatuses', f.mailStatuses.join(','));
    // Redis filters
    if (f.redisStatuses && f.redisStatuses.length > 0) searchParams.set('redisStatuses', f.redisStatuses.join(','));
    if (f.redisCommands && f.redisCommands.length > 0) searchParams.set('redisCommands', f.redisCommands.join(','));
    // Model filters
    if (f.modelActions && f.modelActions.length > 0) searchParams.set('modelActions', f.modelActions.join(','));
    if (f.entities && f.entities.length > 0) searchParams.set('entities', f.entities.join(','));
    if (f.modelSources && f.modelSources.length > 0) searchParams.set('modelSources', f.modelSources.join(','));
    // Notification filters
    if (f.notificationTypes && f.notificationTypes.length > 0) searchParams.set('notificationTypes', f.notificationTypes.join(','));
    if (f.notificationStatuses && f.notificationStatuses.length > 0) searchParams.set('notificationStatuses', f.notificationStatuses.join(','));
    // View filters
    if (f.viewFormats && f.viewFormats.length > 0) searchParams.set('viewFormats', f.viewFormats.join(','));
    if (f.viewStatuses && f.viewStatuses.length > 0) searchParams.set('viewStatuses', f.viewStatuses.join(','));
    // Command filters
    if (f.commandStatuses && f.commandStatuses.length > 0) searchParams.set('commandStatuses', f.commandStatuses.join(','));
    if (f.commandNames && f.commandNames.length > 0) searchParams.set('commandNames', f.commandNames.join(','));
    if (f.commandKinds && f.commandKinds.length > 0) searchParams.set('commandKinds', f.commandKinds.join(','));
    // Gate filters
    if (f.gateNames && f.gateNames.length > 0) searchParams.set('gateNames', f.gateNames.join(','));
    if (f.gateResults && f.gateResults.length > 0) searchParams.set('gateResults', f.gateResults.join(','));
    // Batch filters
    if (f.batchStatuses && f.batchStatuses.length > 0) searchParams.set('batchStatuses', f.batchStatuses.join(','));
    if (f.batchOperations && f.batchOperations.length > 0) searchParams.set('batchOperations', f.batchOperations.join(','));
    // Dump filters
    if (f.dumpStatuses && f.dumpStatuses.length > 0) searchParams.set('dumpStatuses', f.dumpStatuses.join(','));
    if (f.dumpOperations && f.dumpOperations.length > 0) searchParams.set('dumpOperations', f.dumpOperations.join(','));
    if (f.dumpFormats && f.dumpFormats.length > 0) searchParams.set('dumpFormats', f.dumpFormats.join(','));
    // GraphQL filters
    if (f.operationTypes && f.operationTypes.length > 0) searchParams.set('operationTypes', f.operationTypes.join(','));
    if (f.operationNames && f.operationNames.length > 0) searchParams.set('operationNames', f.operationNames.join(','));
    if (f.hasErrors !== undefined) searchParams.set('hasErrors', f.hasErrors.toString());
    if (f.hasN1 !== undefined) searchParams.set('hasN1', f.hasN1.toString());
    if (f.nPlusOne !== undefined) searchParams.set('nPlusOne', f.nPlusOne.toString());
    // Message filters
    if (f.messageStatuses && f.messageStatuses.length > 0) searchParams.set('messageStatuses', f.messageStatuses.join(','));
    if (f.messageTransports && f.messageTransports.length > 0) searchParams.set('messageTransports', f.messageTransports.join(','));
    if (f.messagePatterns && f.messagePatterns.length > 0) searchParams.set('messagePatterns', f.messagePatterns.join(','));
    // WebSocket filters
    if (f.websocketStatuses && f.websocketStatuses.length > 0) searchParams.set('websocketStatuses', f.websocketStatuses.join(','));
    if (f.websocketEvents && f.websocketEvents.length > 0) searchParams.set('websocketEvents', f.websocketEvents.join(','));
    if (f.gateways && f.gateways.length > 0) searchParams.set('gateways', f.gateways.join(','));
    // Common filters
    if (f.requestId) searchParams.set('requestId', f.requestId);
    if (f.traceId) searchParams.set('traceId', f.traceId);
    if (f.tags && f.tags.length > 0) searchParams.set('tags', f.tags.join(','));
    if (f.search) searchParams.set('search', f.search);
    if (f.from) searchParams.set('from', f.from);
    if (f.to) searchParams.set('to', f.to);
    if (f.minDuration !== undefined) searchParams.set('minDuration', f.minDuration.toString());
    if (f.maxDuration !== undefined) searchParams.set('maxDuration', f.maxDuration.toString());
  }

  return fetchApi(`/entries/cursor?${searchParams.toString()}`);
}

export async function getLatestSequence(
  type?: EntryType,
): Promise<ApiResponse<number | null>> {
  const searchParams = new URLSearchParams();
  if (type) searchParams.set('type', type);
  return fetchApi(`/entries/latest-sequence?${searchParams.toString()}`);
}

export async function checkNewEntries(
  afterSequence: number,
  type?: EntryType,
): Promise<ApiResponse<CheckNewResponse>> {
  const searchParams = new URLSearchParams();
  searchParams.set('afterSequence', afterSequence.toString());
  if (type) searchParams.set('type', type);
  return fetchApi(`/entries/check-new?${searchParams.toString()}`);
}

/**
 * Storage and pruning API functions
 */
export async function getStorageStats(): Promise<ApiResponse<StorageStats>> {
  return fetchApi('/storage/stats');
}

export async function getPruningStatus(): Promise<ApiResponse<PruningStatus>> {
  return fetchApi('/pruning/status');
}

export async function runPruning(): Promise<{
  success: boolean;
  data: { deleted: number; lastRun: string; nextRun: string };
}> {
  return fetchApi('/pruning/run', { method: 'POST' });
}

// ==================== Tag API Functions ====================

/**
 * The tags being monitored, with how many entries carry each.
 *
 * Monitoring a tag is how a reader says *do not let these go*: its entries are
 * kept when pruning runs. The store's `maxEntries` ceiling still applies.
 */
export async function getMonitoredTags(): Promise<
  ApiResponse<{ id: number; tag: string; createdAt: string; count: number }[]>
> {
  return fetchApi('/tags/monitored');
}

export async function addMonitoredTag(
  tag: string,
): Promise<{ success: boolean; data: { tag: string } }> {
  return fetchApi('/tags/monitored', {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ tag }),
  });
}

export async function removeMonitoredTag(tag: string): Promise<{ success: boolean }> {
  return fetchApi(`/tags/monitored/${encodeURIComponent(tag)}`, { method: 'DELETE' });
}

/**
 * Add tags to an entry
 */
export async function addTagsToEntry(
  entryId: number,
  tags: string[],
): Promise<{ success: boolean; data: string[] }> {
  return fetchApi(`/tags/entry/${entryId}`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ tags }),
  });
}

/**
 * Remove tags from an entry
 */
export async function removeTagsFromEntry(
  entryId: number,
  tags: string[],
): Promise<{ success: boolean; data: string[] }> {
  return fetchApi(`/tags/entry/${entryId}`, {
    method: 'DELETE',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ tags }),
  });
}

// ==================== Monitored Tags ====================

/**
 * Mark an entry as resolved
 */
export async function resolveEntry(id: number): Promise<{ success: boolean; data: Entry }> {
  return fetchApi(`/entries/${id}/resolve`, { method: 'PATCH' });
}

/**
 * Mark an entry as unresolved
 */
export async function unresolveEntry(id: number): Promise<{ success: boolean; data: Entry }> {
  return fetchApi(`/entries/${id}/unresolve`, { method: 'PATCH' });
}

// ==================== Family Hash (Grouping) ====================

export interface RecordingStatus {
  isPaused: boolean;
  pausedAt?: string;
  pauseReason?: string;
}

/**
 * Pause recording
 */
export async function pauseRecording(
  reason?: string,
): Promise<{ success: boolean; data: RecordingStatus }> {
  return fetchApi('/recording/pause', {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ reason }),
  });
}

/**
 * Resume recording
 */
export async function resumeRecording(): Promise<{ success: boolean; data: RecordingStatus }> {
  return fetchApi('/recording/resume', { method: 'POST' });
}

/**
 * Get recording status
 */
export async function getRecordingStatus(): Promise<ApiResponse<RecordingStatus>> {
  return fetchApi('/recording/status');
}

export async function getWatcherStatus(): Promise<ApiResponse<WatcherStatusReport[]>> {
  return fetchApi('/watchers');
}

// ==================== Request replay ====================

/**
 * A replay the API refused or could not complete, with its own sentence.
 *
 * The refusals here are the reader's to act on — a masked value still in the
 * draft, a path that is not one of this application's, replay switched off —
 * so the message the API wrote is kept rather than reduced to a status.
 */
export class ReplayRefusedError extends Error {
  constructor(
    readonly status: number,
    readonly code: string | undefined,
    message: string,
  ) {
    super(message);
    this.name = 'ReplayRefusedError';
  }
}

export async function getReplayStatus(): Promise<ApiResponse<ReplayStatus>> {
  return fetchApi('/replay/status');
}

/**
 * Sends a replay. JSON, always: the endpoint refuses any other content type,
 * which is what keeps a page on another site from sending one.
 */
export async function replayRequest(draft: ReplayDraft): Promise<ReplayResult> {
  const response = await fetch(`${API_BASE}/replay`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify(draft),
  });

  const body = (await response.json().catch(() => undefined)) as
    | { data?: ReplayResult | null; error?: { code?: string; message?: string } }
    | undefined;

  if (!response.ok || !body?.data) {
    throw new ReplayRefusedError(
      response.status,
      body?.error?.code,
      body?.error?.message ?? `API error: ${response.status}`,
    );
  }

  return body.data;
}
