import { GraphQLEntry } from './graphql.types';
import { TraceCorrelation } from './trace.types';

/**
 * Every kind of entry there is, at runtime.
 *
 * Declared as a value rather than only as a union because code has to iterate
 * it: the Redis driver's `getStats()` counted from a hand-written list of
 * eighteen and `EntryType` had nineteen, so `graphql` entries were invisible to
 * the dashboard's headline figures — measured on a deployment as
 * `{ total: 0, byType: {} }` while the entries themselves were being recorded
 * and listed correctly. The memory and SQLite drivers count from the data and
 * could not drift; only the literal could.
 */
export const ENTRY_TYPES = [
  'request',
  'query',
  'exception',
  'log',
  'cache',
  'event',
  'job',
  'schedule',
  'mail',
  'http-client',
  'redis',
  'model',
  'notification',
  'view',
  'command',
  'gate',
  'batch',
  'dump',
  'graphql',
  'message',
  'websocket',
] as const;

export type EntryType = (typeof ENTRY_TYPES)[number];

export interface BaseEntry {
  id?: number;
  type: EntryType;
  requestId?: string;
  createdAt?: string;
  // New fields for tagging and grouping
  familyHash?: string;
  tags?: string[];
  resolvedAt?: string;
}

/**
 * Authenticated user information captured from request.user
 */
export interface RequestUser {
  id: string | number;
  name?: string;
  email?: string;
}

/**
 * A statement a request ran over and over: an N+1, by the query watcher's
 * `nPlusOne` rule.
 */
export interface NPlusOneFinding {
  /** The statement with its values taken out, as it was compared. */
  query: string;
  /** How many times the request ran it. */
  count: number;
  /** Milliseconds those runs took between them. */
  duration: number;
}

/**
 * A payload field the watcher's configuration kept out of the entry — a path
 * for a nested one, `origin.data` — and the option that did, as written in
 * `NestLensModule.forRoot`:
 * `{ field: 'responseData', option: 'watchers.graphql.captureResponse' }`.
 *
 * An absent field is otherwise ambiguous: a GraphQL error has no data, a GET
 * has no body. Listed whenever the option is off on a path where the field is
 * recorded, whether or not there was anything to record, so a reader is told
 * which switch to turn rather than shown nothing.
 */
export type NotCaptured<F extends string = string> = {
  field: F;
  option: string;
};

export interface RequestEntry extends BaseEntry {
  type: 'request';
  payload: TraceCorrelation & {
    method: string;
    url: string;
    path: string;
    query: Record<string, unknown>;
    params: Record<string, unknown>;
    /** Absent where `captureHeaders` is off. */
    headers?: Record<string, string>;
    /**
     * The Host the request was sent to, as its `Host` header named it, port
     * included: recorded whatever `captureHeaders` says, for the hostname
     * filter and for replay. Absent on entries recorded before 0.21.2.
     */
    hostname?: string;
    body?: unknown;
    ip?: string;
    userAgent?: string;
    statusCode: number;
    responseBody?: unknown;
    responseHeaders?: Record<string, string>;
    duration: number;
    /**
     * Heap growth across the handler, when `watchers.request.captureMemory` is
     * on. Absent otherwise, which is the default — see that option for why.
     */
    memory?: number;
    // New fields for Telescope-like features
    controllerAction?: string;
    handler?: string;
    user?: RequestUser;
    session?: Record<string, unknown>;
    tags?: string[];
    /**
     * Indicates if this request is a GraphQL request.
     * Detection based on:
     * - POST method
     * - Content-Type: application/json or application/graphql
     * - Body contains 'query' field with GraphQL syntax
     *
     * GraphQL requests are excluded from the Requests watcher
     * and only shown in the GraphQL watcher.
     */
    isGraphQL?: boolean;
    /**
     * The handler threw something other than an HttpException below 500,
     * whatever status the application's exception filter answered with.
     * Absent otherwise.
     */
    failed?: boolean;
    /**
     * The statements this request ran as an N+1, when the query watcher found
     * any. Absent otherwise. Each run of them is tagged `N+1`.
     */
    nPlusOne?: NPlusOneFinding[];
    /**
     * The id of the entry this request replays, when it was sent by request
     * replay. Absent otherwise. Such a request is tagged `REPLAY`.
     */
    replayOf?: number;
    /**
     * What `captureHeaders`, `captureBody`, `captureResponse`,
     * `captureResponseHeaders`, `captureUser` or `captureSession` kept out.
     */
    notCaptured?: NotCaptured<
      'headers' | 'body' | 'responseBody' | 'responseHeaders' | 'user' | 'session'
    >[];
  };
}

export interface QueryEntry extends BaseEntry {
  type: 'query';
  payload: TraceCorrelation & {
    query: string;
    parameters?: unknown[];
    /**
     * The statement's inlined literals were replaced with `?`, as they are
     * where parameters are not recorded, so `query` is not the text that ran.
     */
    literalsRemoved?: boolean;
    duration: number;
    slow: boolean;
    /** `'typeorm'`, `'prisma'` or `'mongodb'` from the watcher; whatever a custom integration sets. */
    source?: string;
    /** The TypeORM `DataSource` name, or a MongoDB command's database. Prisma queries carry none. */
    connection?: string;
    /** The driver's message, when the query failed; absent when it succeeded. */
    error?: string;
    /** Never set by the watcher; for a custom integration that has one to give. */
    stack?: string;
    /** `parameters`, where `captureParameters` is off: by default outside development, local and test. */
    notCaptured?: NotCaptured<'parameters'>[];
  };
}

export interface ExceptionEntry extends BaseEntry {
  type: 'exception';
  payload: TraceCorrelation & {
    name: string;
    message: string;
    stack?: string;
    code?: string | number;
    context?: string;
    /**
     * The status the request was answered with; for a resolver's error, the
     * status it stands for. On an HTTP request whose answer never went out —
     * its caller left first — the status it would have been answered with.
     * Absent outside a request.
     */
    status?: number;
    /**
     * What this exception replaced, when something between the handler and
     * the filter mapped one error to another — an interceptor's
     * `catchError(() => throwError(() => new BadGatewayException()))` — or its
     * own `cause`. The entry is the exception the client was answered with.
     */
    cause?: { name: string; message: string; stack?: string };
    request?: {
      method: string;
      url: string;
      body?: unknown;
    };
    /** The microservice message or WebSocket event being handled, for an exception outside HTTP. */
    origin?: {
      type: 'message' | 'websocket';
      /** The message pattern, or the WebSocket event name. */
      pattern: string;
      /** The microservice transport; absent for a WebSocket event. */
      transport?: string;
      data?: unknown;
    };
    /**
     * `request.body`, where the request watcher's `captureBody` is off;
     * `origin.data`, where the message or WebSocket watcher's `captureData` is.
     */
    notCaptured?: NotCaptured<'request.body' | 'origin.data'>[];
  };
}

export interface LogEntry extends BaseEntry {
  type: 'log';
  payload: TraceCorrelation & {
    level: 'verbose' | 'debug' | 'log' | 'warn' | 'error' | 'fatal';
    message: string;
    context?: string;
    stack?: string;
    /** The one plain object passed after the message: `log('Paid', { orderId }, 'Billing')`. */
    metadata?: Record<string, unknown>;
  };
}

export interface CacheEntry extends BaseEntry {
  type: 'cache';
  payload: TraceCorrelation & {
    operation: 'get' | 'set' | 'del' | 'clear';
    key: string;
    hit?: boolean;
    value?: unknown;
    ttl?: number;
    duration: number;
  };
}

export interface EventEntry extends BaseEntry {
  type: 'event';
  payload: TraceCorrelation & {
    name: string;
    payload: unknown;
    listeners: string[];
    duration: number;
  };
}

export interface JobEntry extends BaseEntry {
  type: 'job';
  payload: TraceCorrelation & {
    name: string;
    queue: string;
    data: unknown;
    status: 'waiting' | 'active' | 'completed' | 'failed' | 'delayed';
    attempts: number;
    duration?: number;
    error?: string;
    result?: unknown;
  };
}

export interface ScheduleEntry extends BaseEntry {
  type: 'schedule';
  payload: TraceCorrelation & {
    name: string;
    cron?: string;
    interval?: number;
    timeout?: number;
    status: 'started' | 'completed' | 'failed';
    duration?: number;
    error?: string;
    nextRun?: string;
  };
}

export interface MailEntry extends BaseEntry {
  type: 'mail';
  payload: TraceCorrelation & {
    to: string | string[];
    cc?: string | string[];
    bcc?: string | string[];
    subject: string;
    html?: string;
    text?: string;
    from?: string;
    status: 'sent' | 'failed';
    error?: string;
    duration: number;
  };
}

export interface HttpClientEntry extends BaseEntry {
  type: 'http-client';
  payload: TraceCorrelation & {
    method: string;
    url: string;
    hostname?: string;
    path?: string;
    requestHeaders?: Record<string, string>;
    requestBody?: unknown;
    statusCode?: number;
    responseHeaders?: Record<string, string>;
    responseBody?: unknown;
    duration: number;
    error?: string;
    /** What `captureRequestBody` or `captureResponseBody` kept out. */
    notCaptured?: NotCaptured<'requestBody' | 'responseBody'>[];
  };
}

export interface RedisEntry extends BaseEntry {
  type: 'redis';
  payload: TraceCorrelation & {
    command: string;
    args: unknown[];
    duration: number;
    keyPattern?: string;
    status: 'success' | 'error';
    result?: unknown;
    error?: string;
  };
}

export interface ModelEntry extends BaseEntry {
  type: 'model';
  payload: TraceCorrelation & {
    action: 'find' | 'create' | 'update' | 'delete' | 'save';
    entity: string;
    source: 'typeorm' | 'prisma';
    duration: number;
    recordCount?: number;
    data?: unknown;
    where?: unknown;
    error?: string;
    /** `data`, on an insert, an update or a Prisma call, where `captureData` is off. */
    notCaptured?: NotCaptured<'data'>[];
  };
}

export interface NotificationEntry extends BaseEntry {
  type: 'notification';
  payload: TraceCorrelation & {
    type: 'email' | 'sms' | 'push' | 'socket' | 'webhook';
    recipient: string | string[];
    title?: string;
    message?: string;
    metadata?: Record<string, unknown>;
    status: 'sent' | 'failed';
    duration: number;
    error?: string;
    /** `message`, where `captureMessage` is off, which is the default. */
    notCaptured?: NotCaptured<'message'>[];
  };
}

export interface ViewEntry extends BaseEntry {
  type: 'view';
  payload: TraceCorrelation & {
    template: string;
    format: 'html' | 'json' | 'xml' | 'pdf';
    duration: number;
    status: 'rendered' | 'error';
    dataSize?: number;
    outputSize?: number;
    locals?: Record<string, unknown>;
    cacheHit?: boolean;
    error?: string;
    /** `locals`, where `captureData` is off, which is the default. */
    notCaptured?: NotCaptured<'locals'>[];
  };
}

/** Which bus of `@nestjs/cqrs` a command entry was recorded on. */
export type CommandKind = 'command' | 'query' | 'event';

export interface CommandEntry extends BaseEntry {
  type: 'command';
  payload: TraceCorrelation & {
    name: string;
    /**
     * The CommandBus, the QueryBus or the EventBus. Absent on entries recorded
     * before 0.21.0, which are all commands.
     */
    kind?: CommandKind;
    handler?: string;
    /**
     * How the execution ended, recorded once it has. `executing` is on entries
     * recorded before 0.21.0 only, which recorded each command twice.
     */
    status: 'executing' | 'completed' | 'failed';
    duration?: number;
    payload?: unknown;
    result?: unknown;
    error?: string;
    metadata?: Record<string, unknown>;
    /**
     * What `capturePayload` or `captureResult` kept out. The metadata is read
     * out of the payload and goes with it.
     */
    notCaptured?: NotCaptured<'payload' | 'result'>[];
  };
}

export interface GateEntry extends BaseEntry {
  type: 'gate';
  payload: TraceCorrelation & {
    gate: string;
    action: string;
    subject?: string;
    allowed: boolean;
    userId?: string | number;
    reason?: string;
    duration: number;
    context?: Record<string, unknown>;
    /** `context`, where `captureContext` is off. */
    notCaptured?: NotCaptured<'context'>[];
  };
}

export interface BatchEntry extends BaseEntry {
  type: 'batch';
  payload: TraceCorrelation & {
    name: string;
    operation: string;
    totalItems: number;
    processedItems: number;
    failedItems: number;
    duration: number;
    batchSize?: number;
    status: 'completed' | 'partial' | 'failed';
    errors?: string[];
    memory?: number;
  };
}

export interface DumpEntry extends BaseEntry {
  type: 'dump';
  payload: TraceCorrelation & {
    operation: 'export' | 'import' | 'backup' | 'restore' | 'migrate';
    format: 'sql' | 'json' | 'csv' | 'binary';
    source?: string;
    destination?: string;
    recordCount?: number;
    fileSize?: number;
    duration: number;
    status: 'completed' | 'failed';
    compressed?: boolean;
    encrypted?: boolean;
    error?: string;
  };
}

/**
 * What a transport tells a handler about the message it delivered, beyond the
 * data. Each transport sets the fields it has: Kafka a topic, partition, offset
 * and key, NATS a subject, Redis a channel, RabbitMQ an exchange and routing
 * key, MQTT a topic, gRPC a service and method, TCP the peer's address.
 */
export interface MessageTransportContext {
  topic?: string;
  partition?: number;
  offset?: string;
  /** Kafka's message key: chosen by the producer, often an id. */
  key?: string;
  subject?: string;
  channel?: string;
  exchange?: string;
  routingKey?: string;
  redelivered?: boolean;
  qos?: number;
  retain?: boolean;
  service?: string;
  method?: string;
  /** Kafka and NATS headers, RabbitMQ's message headers, gRPC metadata, MQTT 5 user properties. */
  headers?: Record<string, string>;
  /** The TCP peer. */
  remoteAddress?: string;
}

/** A message a microservice handler (`@MessagePattern`, `@EventPattern`) received. */
export interface MessageEntry extends BaseEntry {
  type: 'message';
  payload: TraceCorrelation & {
    /** `tcp`, `redis`, `nats`, `mqtt`, `rmq`, `kafka`, `grpc`, or a custom strategy's name. */
    transport: string;
    /** The pattern the handler matched, as text: an object pattern is written as JSON. */
    pattern: string;
    /** `request` for `@MessagePattern`, which answers; `event` for `@EventPattern`, which does not. */
    kind: 'request' | 'event';
    /** `Controller.method`. */
    handler?: string;
    data?: unknown;
    /** What a request handler answered; an event handler answers nothing. */
    response?: unknown;
    status: 'completed' | 'failed';
    /** The thrown value's message, when the handler failed. */
    error?: string;
    duration: number;
    context?: MessageTransportContext;
    /** The statements this handler ran as an N+1, when the query watcher found any. */
    nPlusOne?: NPlusOneFinding[];
    /** What `captureData` or `captureResponse` kept out. */
    notCaptured?: NotCaptured<'data' | 'response'>[];
  };
}

/** A message a WebSocket gateway's `@SubscribeMessage` handler received. */
export interface WebSocketEntry extends BaseEntry {
  type: 'websocket';
  payload: TraceCorrelation & {
    /** The event name `@SubscribeMessage` was given. */
    event: string;
    /** The gateway's class name. */
    gateway: string;
    /** `Gateway.method`. */
    handler?: string;
    /** `socket.io` or `ws`, read from the client; absent for an adapter NestLens does not know. */
    adapter?: string;
    /** The Socket.IO namespace. */
    namespace?: string;
    /** The Socket.IO socket id. */
    clientId?: string;
    /** The client's address, from the handshake. */
    ip?: string;
    data?: unknown;
    /** What the handler returned: the acknowledgement, or the event it sends back. */
    response?: unknown;
    status: 'completed' | 'failed';
    error?: string;
    duration: number;
    /** The statements this handler ran as an N+1, when the query watcher found any. */
    nPlusOne?: NPlusOneFinding[];
    /** What `captureData` or `captureResponse` kept out. */
    notCaptured?: NotCaptured<'data' | 'response'>[];
  };
}

export type Entry =
  | RequestEntry
  | QueryEntry
  | ExceptionEntry
  | LogEntry
  | CacheEntry
  | EventEntry
  | JobEntry
  | ScheduleEntry
  | MailEntry
  | HttpClientEntry
  | RedisEntry
  | ModelEntry
  | NotificationEntry
  | ViewEntry
  | CommandEntry
  | GateEntry
  | BatchEntry
  | DumpEntry
  | GraphQLEntry
  | MessageEntry
  | WebSocketEntry;

/**
 * An entry that has been through storage.
 *
 * `id` and `createdAt` are optional on {@link Entry} because a watcher has
 * neither when it hands an entry over — storage assigns both. Every read path
 * then knows they are there, which used to be written as a non-null assertion
 * at each use. Saying it once in the type is the same claim, checked by the
 * compiler instead of asserted by hand.
 */
export type StoredEntry = Entry & { id: number; createdAt: string };

/**
 * What `find` narrows by.
 *
 * It used to declare thirteen more fields under a heading that said "advanced
 * filtering", and no storage read any of them: a caller could ask `find` for
 * `{ method: 'POST', statusCodeMin: 500 }` and receive every entry there is,
 * with nothing to say the request had been ignored. Narrowing beyond this is
 * `findWithCursor`'s `filters`, which every backend applies before it chooses
 * a page — and which is checked against all three in the parity suite.
 */
export interface EntryFilter {
  type?: EntryType;
  requestId?: string;
  from?: Date;
  to?: Date;
  limit?: number;
  offset?: number;
}

/**
 * Cursor-based pagination parameters with optional filters
 */
export interface CursorPaginationParams {
  limit?: number;
  beforeSequence?: number;
  afterSequence?: number;
  // Filter fields - all arrays use OR logic within, AND logic between categories
  filters?: {
    /**
     * The window an entry has to fall inside, as ISO 8601 instants.
     *
     * Strings rather than Dates: these arrive from a query string, they are
     * compared against `createdAt` which is a string, and SQLite compares them
     * as text. Turning them into Dates and back was a conversion in both
     * directions for no gain.
     */
    from?: string;
    to?: string;
    /**
     * How long the thing took, in milliseconds.
     *
     * Every entry that measures anything carries `duration`, and there was no
     * way to ask about it: the only related filter was `slow`, a boolean the
     * query watcher sets from its own threshold, so "requests over 500ms" —
     * the first question anybody asks a debugging tool — had no answer.
     */
    minDuration?: number;
    maxDuration?: number;
    /** Everything one request produced. */
    requestId?: string;
    /**
     * Everything recorded inside one OpenTelemetry trace, of any type: the
     * `traceId` the collector put on each entry.
     */
    traceId?: string;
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
    /** Which CQRS bus: `command`, `query` or `event`. An entry with no `kind` is a command. */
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
    operationTypes?: string[]; // 'query' | 'mutation' | 'subscription'
    operationNames?: string[];
    hasErrors?: boolean;
    hasN1?: boolean;
    /**
     * Requests and queries the query watcher found an N+1 in: the entries
     * tagged `N+1`. `false` asks for the ones without it.
     */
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
    tags?: string[];
    search?: string;
  };
}

/**
 * Pagination metadata for cursor-based pagination
 */
export interface CursorPaginationMeta {
  hasMore: boolean;
  oldestSequence: number | null;
  newestSequence: number | null;
  total: number;
}

/**
 * Response with cursor pagination
 */
export interface CursorPaginatedResponse<T> {
  data: T[];
  meta: CursorPaginationMeta;
}

/**
 * Storage statistics
 */
export interface StorageStats {
  total: number;
  byType: Record<EntryType, number>;
  oldestEntry: string | null;
  newestEntry: string | null;
  databaseSize?: number;
}

export interface EntryStats {
  total: number;
  byType: Record<EntryType, number>;
  avgResponseTime?: number;
  slowQueries?: number;
  exceptions?: number;
  unresolvedExceptions?: number;
}
