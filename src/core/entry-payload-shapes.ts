import { Entry, EntryType, NotCaptured, TraceCorrelation } from '../types';

/**
 * What a payload key NestLens defines holds, and so how a masking term treats it.
 *
 * - `owned`: a field that describes the entry — its status, duration, method,
 *   path, name, key — and that tags, stats, filters, grouping or alerting
 *   read. Masked only by a term that is its name exactly: `code` is in
 *   `statusCode` and is not its name, `message` is a log line's.
 * - `content`: what the application or its caller handed over — a body,
 *   headers, a job's data, a mail's recipients, a client's address, an error's
 *   text, a value nothing in NestLens reads. Masked by
 *   name exactly as any other field, the container's own name included, so a
 *   term that used to hide all of a job's `data` still does.
 * - `user`: the authenticated user, as NestLens recorded it. Masked as
 *   `content`, and by `sensitiveUserFields` as well — the key and every key
 *   under it.
 * - `headers`: a set of HTTP headers, as a request, a response, an outgoing
 *   call, a GraphQL operation or a message carried them. Masked as `content`,
 *   and each header by `sensitiveHeaders` as well — the one place those terms
 *   apply, so a header is masked the same way in every entry that records it.
 * - `host`: a request's Host as its header named it, which NestLens keeps
 *   apart from the headers. Owned, and masked as well wherever the `host`
 *   header would be — by a header or body term that covers that name — so a
 *   term meant to hide it reaches the copy too.
 * - a shape: an object NestLens structures itself — an exception's `request`,
 *   a GraphQL error — whose keys are classified the same way. For an array it
 *   describes each item. Its exact name masks it whole; a term its name only
 *   contains hides every key beneath that is not NestLens's own.
 *
 * Every value is walked with every masking rule whatever its label:
 * `headers.authorization` and `body.password` are masked, a URL keeps its
 * query string masked, and an object found where a string was expected is
 * masked as data.
 */
export type FieldRule = 'owned' | 'content' | 'user' | 'headers' | 'host' | PayloadShape;

/** A payload's keys, each with what it holds. A key not listed is data. */
export interface PayloadShape {
  readonly [key: string]: FieldRule;
}

type Element<T> = T extends readonly (infer U)[] ? U : T;

type RuleFor<V> =
  | 'owned'
  | 'content'
  | 'user'
  | 'headers'
  | 'host'
  | (NonNullable<Element<V>> extends object ? ShapeOf<NonNullable<Element<V>>> : never);

/**
 * Every key of `P`, and nothing else.
 *
 * So a field added to an entry type does not compile until it is classified
 * here, and a field removed from one does not linger.
 */
type ShapeOf<P> = { readonly [K in keyof Required<P>]: RuleFor<P[K]> };

type PayloadOf<T extends EntryType> = Extract<Entry, { type: T }>['payload'];

/**
 * Which payload keys each entry type defines, and which of them hold the
 * application's data.
 *
 * Masking by name used to walk the whole payload, and a term matches by
 * normalised substring, so a term meant for the application's fields matched
 * NestLens's own: `sensitiveParams: ['code']` — added to hide one-time
 * passwords — stored every request's `statusCode` as the mask, and with it went
 * the failures webhook, the ERROR tag, the dashboard's status and its filters.
 * The collector masks a key marked `owned` here, or a nested shape's name,
 * only under a term that is that name; everything else is matched by
 * substring, as before.
 */
/**
 * The trace the collector reads off the active span, on every entry type: ids
 * and a flag NestLens writes, which the dashboard links to and filters by.
 */
const TRACE_FIELDS = {
  traceId: 'owned',
  spanId: 'owned',
  traceSampled: 'owned',
} as const satisfies ShapeOf<TraceCorrelation>;

/**
 * The fields a watcher's configuration kept out, each with the option that
 * did. A list of NestLens's own records rather than a map keyed by field: a
 * key named `session` or `body` would be masked by the terms meant for the
 * application's own.
 */
const NOT_CAPTURED = { field: 'owned', option: 'owned' } as const satisfies ShapeOf<NotCaptured>;

export const ENTRY_PAYLOAD_SHAPES: { readonly [T in EntryType]: ShapeOf<PayloadOf<T>> } = {
  request: {
    ...TRACE_FIELDS,
    method: 'owned',
    url: 'owned',
    path: 'owned',
    query: 'content',
    params: 'content',
    headers: 'headers',
    // The host the request was sent to, which the hostname filter reads.
    hostname: 'host',
    body: 'content',
    // The caller's address and client, as it reported them: personal data a
    // reader may have named to hide.
    ip: 'content',
    userAgent: 'content',
    statusCode: 'owned',
    responseBody: 'content',
    responseHeaders: 'headers',
    duration: 'owned',
    memory: 'owned',
    controllerAction: 'owned',
    handler: 'owned',
    // Who made the request, as the application's auth layer described them.
    user: 'user',
    session: 'content',
    tags: 'owned',
    isGraphQL: 'owned',
    failed: 'owned',
    // NestLens's own finding: a statement with every value taken out.
    nPlusOne: { query: 'owned', count: 'owned', duration: 'owned' },
    // NestLens's own link: the id of the entry a replay was sent from.
    replayOf: 'owned',
    notCaptured: NOT_CAPTURED,
  },
  query: {
    ...TRACE_FIELDS,
    query: 'owned',
    parameters: 'content',
    literalsRemoved: 'owned',
    duration: 'owned',
    slow: 'owned',
    source: 'owned',
    connection: 'content',
    error: 'content',
    stack: 'owned',
    notCaptured: NOT_CAPTURED,
  },
  exception: {
    ...TRACE_FIELDS,
    name: 'owned',
    message: 'owned',
    stack: 'owned',
    code: 'owned',
    context: 'owned',
    status: 'owned',
    cause: { name: 'owned', message: 'owned', stack: 'owned' },
    request: { method: 'owned', url: 'owned', body: 'content' },
    origin: { type: 'owned', pattern: 'owned', transport: 'owned', data: 'content' },
    notCaptured: NOT_CAPTURED,
  },
  log: {
    ...TRACE_FIELDS,
    level: 'owned',
    message: 'owned',
    context: 'owned',
    stack: 'owned',
    metadata: 'content',
  },
  cache: {
    ...TRACE_FIELDS,
    operation: 'owned',
    key: 'owned',
    hit: 'owned',
    value: 'content',
    ttl: 'owned',
    duration: 'owned',
  },
  event: {
    ...TRACE_FIELDS,
    name: 'owned',
    payload: 'content',
    listeners: 'owned',
    duration: 'owned',
  },
  job: {
    ...TRACE_FIELDS,
    name: 'owned',
    queue: 'owned',
    data: 'content',
    status: 'owned',
    attempts: 'owned',
    duration: 'owned',
    error: 'content',
    result: 'content',
  },
  schedule: {
    ...TRACE_FIELDS,
    name: 'owned',
    cron: 'owned',
    interval: 'owned',
    timeout: 'owned',
    status: 'owned',
    duration: 'owned',
    error: 'content',
    nextRun: 'owned',
  },
  mail: {
    ...TRACE_FIELDS,
    to: 'content',
    cc: 'content',
    bcc: 'content',
    subject: 'content',
    html: 'content',
    text: 'content',
    from: 'content',
    status: 'owned',
    error: 'content',
    duration: 'owned',
  },
  'http-client': {
    ...TRACE_FIELDS,
    method: 'owned',
    url: 'owned',
    hostname: 'owned',
    path: 'owned',
    requestHeaders: 'headers',
    requestBody: 'content',
    statusCode: 'owned',
    responseHeaders: 'headers',
    responseBody: 'content',
    duration: 'owned',
    error: 'content',
    notCaptured: NOT_CAPTURED,
  },
  redis: {
    ...TRACE_FIELDS,
    command: 'owned',
    args: 'content',
    duration: 'owned',
    keyPattern: 'content',
    status: 'owned',
    result: 'content',
    error: 'content',
  },
  model: {
    ...TRACE_FIELDS,
    action: 'owned',
    entity: 'owned',
    source: 'owned',
    duration: 'owned',
    recordCount: 'owned',
    data: 'content',
    where: 'content',
    error: 'content',
    notCaptured: NOT_CAPTURED,
  },
  notification: {
    ...TRACE_FIELDS,
    type: 'owned',
    recipient: 'content',
    title: 'content',
    message: 'content',
    metadata: 'content',
    status: 'owned',
    duration: 'owned',
    error: 'content',
    notCaptured: NOT_CAPTURED,
  },
  view: {
    ...TRACE_FIELDS,
    template: 'owned',
    format: 'owned',
    duration: 'owned',
    status: 'owned',
    dataSize: 'owned',
    outputSize: 'owned',
    locals: 'content',
    cacheHit: 'owned',
    error: 'content',
    notCaptured: NOT_CAPTURED,
  },
  command: {
    ...TRACE_FIELDS,
    name: 'owned',
    kind: 'owned',
    handler: 'owned',
    status: 'owned',
    duration: 'owned',
    payload: 'content',
    result: 'content',
    error: 'content',
    metadata: 'content',
    notCaptured: NOT_CAPTURED,
  },
  gate: {
    ...TRACE_FIELDS,
    gate: 'owned',
    action: 'owned',
    subject: 'owned',
    allowed: 'owned',
    userId: 'user',
    reason: 'content',
    duration: 'owned',
    context: 'content',
    notCaptured: NOT_CAPTURED,
  },
  batch: {
    ...TRACE_FIELDS,
    name: 'owned',
    operation: 'owned',
    totalItems: 'owned',
    processedItems: 'owned',
    failedItems: 'owned',
    duration: 'owned',
    batchSize: 'owned',
    status: 'owned',
    errors: 'content',
    memory: 'owned',
  },
  dump: {
    ...TRACE_FIELDS,
    operation: 'owned',
    format: 'owned',
    source: 'content',
    destination: 'content',
    recordCount: 'owned',
    fileSize: 'owned',
    duration: 'owned',
    status: 'owned',
    compressed: 'owned',
    encrypted: 'owned',
    error: 'content',
  },
  graphql: {
    ...TRACE_FIELDS,
    operationName: 'owned',
    operationType: 'owned',
    query: 'owned',
    queryHash: 'owned',
    variables: 'content',
    duration: 'owned',
    parsingDuration: 'owned',
    validationDuration: 'owned',
    executionDuration: 'owned',
    statusCode: 'owned',
    hasErrors: 'owned',
    errors: {
      message: 'content',
      path: 'owned',
      locations: { line: 'owned', column: 'owned' },
      // Whatever a resolver attached to the error.
      extensions: 'content',
    },
    errorCount: 'owned',
    responseData: 'content',
    resolverCount: 'owned',
    fieldCount: 'owned',
    depthReached: 'owned',
    potentialN1: { field: 'owned', parentType: 'owned', count: 'owned', suggestion: 'owned' },
    ip: 'content',
    userAgent: 'content',
    headers: 'headers',
    user: 'user',
    tags: 'owned',
    batchIndex: 'owned',
    batchSize: 'owned',
    batchId: 'owned',
    subscriptionId: 'owned',
    subscriptionEvent: 'owned',
    messageCount: 'owned',
    subscriptionDuration: 'owned',
    fieldTraces: {
      path: 'owned',
      parentType: 'owned',
      fieldName: 'owned',
      returnType: 'owned',
      startOffset: 'owned',
      duration: 'owned',
    },
    notCaptured: NOT_CAPTURED,
  },
  message: {
    ...TRACE_FIELDS,
    nPlusOne: { query: 'owned', count: 'owned', duration: 'owned' },
    transport: 'owned',
    pattern: 'owned',
    kind: 'owned',
    handler: 'owned',
    data: 'content',
    response: 'content',
    status: 'owned',
    error: 'content',
    duration: 'owned',
    // Where the transport delivered it from. The key and the headers are what
    // the producer put there; the peer's address is personal data, as a
    // request's `ip` is.
    context: {
      topic: 'owned',
      partition: 'owned',
      offset: 'owned',
      key: 'content',
      subject: 'owned',
      channel: 'owned',
      exchange: 'owned',
      routingKey: 'owned',
      redelivered: 'owned',
      qos: 'owned',
      retain: 'owned',
      service: 'owned',
      method: 'owned',
      headers: 'headers',
      remoteAddress: 'content',
    },
    notCaptured: NOT_CAPTURED,
  },
  websocket: {
    ...TRACE_FIELDS,
    nPlusOne: { query: 'owned', count: 'owned', duration: 'owned' },
    event: 'owned',
    gateway: 'owned',
    handler: 'owned',
    adapter: 'owned',
    namespace: 'owned',
    clientId: 'owned',
    ip: 'content',
    data: 'content',
    response: 'content',
    status: 'owned',
    error: 'content',
    duration: 'owned',
    notCaptured: NOT_CAPTURED,
  },
};
