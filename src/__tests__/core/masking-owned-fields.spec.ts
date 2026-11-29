/**
 * A masking term reaches the application's data, never NestLens's own fields.
 *
 * Reported from a production deployment that added `code` to
 * `security.dataMasking.sensitiveParams` to hide one-time passwords. Terms
 * match by normalised substring, and the whole payload was walked with them,
 * so every request entry was stored as
 *
 *     statusCode: '***REDACTED***'
 *
 * and everything that reads it went wrong at once: `alerting.events:
 * 'failures'` never fired for a 5xx, the ERROR and SUCCESS tags were never
 * applied, and the dashboard's status column, stats and filters had nothing to
 * read. `id`, `key`, `status`, `name`, `type` and `time` break some other entry
 * type the same way.
 *
 * What a term matches is a name the application chose — a body field, a query
 * parameter, a header, a job's data — and never one NestLens chose for an
 * entry. The containers NestLens names (`body`, `headers`, `data`, …) are
 * still walked with every rule; only their names, and the fields beside them,
 * are not candidates.
 */
import { describe, it, expect, afterEach } from 'vitest';
import { Test } from '@nestjs/testing';
import { AlertingService } from '../../core/alerting.service';
import { CollectorService } from '../../core/collector.service';
import { DataMaskerService } from '../../core/data-masker.service';
import { MaskingTerms } from '../../core/masking-terms';
import { FamilyHashService } from '../../core/family-hash.service';
import { markSanitized } from '../../core/sanitized-payload';
import { MemoryStorage } from '../../core/storage/memory.storage';
import { STORAGE } from '../../core/storage/storage.interface';
import { TagService } from '../../core/tag.service';
import { NESTLENS_CONFIG, NestLensConfig } from '../../nestlens.config';
import { Entry, ENTRY_TYPES, EntryType } from '../../types';

const REDACTED = '***REDACTED***';
const WEBHOOK = 'http://alerts.test/hook';

/** What the deployment configured, and the other common words that collide. */
const COMMON_TERMS = ['code', 'id', 'key', 'status', 'name', 'type', 'time'];

/**
 * Fields NestLens defines, with values that must come back exactly as given
 * under every term that does not name them exactly.
 *
 * Written out here rather than read from the implementation's classification,
 * so a field that classification forgets is caught rather than agreed with.
 * Values carry no query string, so URL masking has nothing to do to them.
 */
const KEPT: Record<EntryType, Record<string, unknown>> = {
  request: {
    method: 'POST',
    url: '/auth/otp',
    path: '/auth/otp',
    statusCode: 503,
    duration: 12,
    memory: 2048,
    controllerAction: 'AuthController.verify',
    handler: 'verify',
    tags: ['otp'],
    isGraphQL: false,
  },
  query: {
    query: 'SELECT id, code FROM otp WHERE key = $1',
    duration: 3,
    slow: false,
    source: 'typeorm',
    stack: 'QueryFailedError: relation "otp" does not exist',
  },
  exception: {
    name: 'ServiceUnavailableException',
    message: 'upstream down',
    stack: 'ServiceUnavailableException: upstream down',
    code: 'E_UPSTREAM',
    context: 'HTTP',
  },
  log: { level: 'error', message: 'otp failed', context: 'AuthService', stack: 'Error: x' },
  cache: { operation: 'set', key: 'otp:42', hit: false, ttl: 60, duration: 1 },
  event: { name: 'otp.sent', listeners: ['AuthListener.onSent'], duration: 2 },
  job: {
    name: 'send-otp',
    queue: 'sms',
    status: 'failed',
    attempts: 3,
    duration: 40,
  },
  schedule: {
    name: 'rotate-keys',
    cron: '0 * * * *',
    interval: 1000,
    timeout: 500,
    status: 'failed',
    duration: 9,
    nextRun: '2026-11-29T10:00:00.000Z',
  },
  mail: {
    status: 'failed',
    duration: 30,
  },
  'http-client': {
    method: 'POST',
    url: 'https://sms.test/v1/send',
    hostname: 'sms.test',
    path: '/v1/send',
    statusCode: 502,
    duration: 80,
  },
  redis: {
    command: 'SET',
    duration: 1,
    status: 'error',
  },
  model: {
    action: 'create',
    entity: 'OtpCode',
    source: 'prisma',
    duration: 4,
    recordCount: 1,
  },
  notification: {
    type: 'sms',
    status: 'failed',
    duration: 15,
  },
  view: {
    template: 'otp.hbs',
    format: 'html',
    duration: 6,
    status: 'error',
    dataSize: 120,
    outputSize: 900,
    cacheHit: false,
  },
  command: {
    name: 'VerifyOtpCommand',
    handler: 'VerifyOtpHandler',
    status: 'failed',
    duration: 7,
  },
  gate: {
    gate: 'otp',
    action: 'verify',
    subject: 'OtpCode',
    allowed: false,
    duration: 1,
  },
  batch: {
    name: 'import-codes',
    operation: 'insert',
    totalItems: 10,
    processedItems: 8,
    failedItems: 2,
    duration: 100,
    batchSize: 5,
    status: 'partial',
    memory: 4096,
  },
  dump: {
    operation: 'export',
    format: 'json',
    recordCount: 10,
    fileSize: 2048,
    duration: 50,
    status: 'failed',
    compressed: true,
    encrypted: false,
  },
  graphql: {
    operationName: 'VerifyCode',
    operationType: 'mutation',
    query: 'mutation VerifyCode($code: String!) { verify(code: $code) { id } }',
    queryHash: 'abc123',
    duration: 20,
    parsingDuration: 1,
    validationDuration: 1,
    executionDuration: 18,
    statusCode: 500,
    hasErrors: true,
    errorCount: 1,
    resolverCount: 3,
    fieldCount: 2,
    depthReached: 2,
    tags: ['otp'],
    batchIndex: 0,
    batchSize: 1,
    batchId: 'b-1',
    subscriptionId: 's-1',
    subscriptionEvent: 'error',
    messageCount: 4,
    subscriptionDuration: 900,
  },
  message: {
    transport: 'kafka',
    pattern: 'otp.requested',
    kind: 'event',
    handler: 'OtpController.onRequested',
    status: 'completed',
    duration: 4,
  },
  websocket: {
    event: 'otp:verify',
    gateway: 'OtpGateway',
    handler: 'OtpGateway.verify',
    adapter: 'socket.io',
    namespace: '/otp',
    clientId: 'Zx81Ab',
    status: 'failed',
    duration: 3,
  },
};

/**
 * Where an entry carries what the application, or its caller, handed over.
 *
 * Masked by name as any field is, their own names included: a term that hid
 * all of a job's `data` before still does.
 */
const CONTAINERS: Record<EntryType, string[]> = {
  request: [
    'query',
    'params',
    'headers',
    'body',
    'ip',
    'userAgent',
    'responseBody',
    'responseHeaders',
    'user',
    'session',
  ],
  query: ['parameters', 'connection', 'error'],
  exception: [],
  log: ['metadata'],
  cache: ['value'],
  event: ['payload'],
  job: ['data', 'result', 'error'],
  schedule: ['error'],
  mail: ['to', 'cc', 'bcc', 'subject', 'html', 'text', 'from', 'error'],
  'http-client': ['requestHeaders', 'requestBody', 'responseHeaders', 'responseBody', 'error'],
  redis: ['args', 'keyPattern', 'result', 'error'],
  model: ['data', 'where', 'error'],
  notification: ['metadata', 'recipient', 'title', 'message', 'error'],
  view: ['locals', 'error'],
  command: ['payload', 'result', 'error', 'metadata'],
  gate: ['userId', 'reason', 'context'],
  batch: ['errors'],
  dump: ['source', 'destination', 'error'],
  graphql: ['variables', 'responseData', 'ip', 'userAgent', 'headers', 'user'],
  message: ['data', 'response', 'error'],
  websocket: ['ip', 'data', 'response', 'error'],
};

/** A field name as terms are compared with it. */
const normalised = (name: string): string => name.toLowerCase().replace(/[^a-z0-9]/g, '');

/**
 * The terms each field is tried against: the common words, every name the
 * entry type defines, and each name less its first letter — a term that ends
 * the name without being it.
 */
const termsFor = (type: EntryType): string[] => {
  const names = Object.keys(KEPT[type]);
  return [
    ...new Set([
      ...COMMON_TERMS,
      ...names,
      ...names.filter((name) => normalised(name).length > 3).map((name) => name.slice(1)),
    ]),
  ];
};

/** What an application put there: an OTP by the deployment's name and another. */
const userData = (): Record<string, unknown> => ({
  code: '123456',
  otpCode: '654321',
  profile: { id: 'user-7', code: '777777' },
});

const payloadFor = (type: EntryType): Record<string, unknown> => ({
  ...structuredClone(KEPT[type]),
  ...Object.fromEntries(CONTAINERS[type].map((key) => [key, userData()])),
});

describe('masking terms and the fields NestLens defines', () => {
  const recorded = async (
    type: EntryType,
    payload: Record<string, unknown>,
    terms: string[],
  ): Promise<Record<string, unknown>> => {
    const saved: Entry[] = [];
    const storage = {
      save: async (entry: Entry) => entry,
      saveBatch: async (entries: Entry[]) => {
        saved.push(...entries);
        return entries;
      },
      updateFamilyHash: async () => undefined,
    };
    const collector = new CollectorService(
      storage as never,
      { enabled: true } as NestLensConfig,
      new DataMaskerService({ sensitiveParams: terms }),
    );

    await collector.collect(type, payload as never);
    await collector.flush();
    await collector.onModuleDestroy();

    return saved[0].payload as Record<string, unknown>;
  };

  it('covers every entry type', () => {
    expect(Object.keys(KEPT).sort()).toEqual([...ENTRY_TYPES].sort());
    expect(Object.keys(CONTAINERS).sort()).toEqual([...ENTRY_TYPES].sort());
  });

  describe.each([...ENTRY_TYPES])('%s', (type) => {
    it('masks a field it defines under a term that names it exactly, and under no other', async () => {
      // The reported case is the first of these: `code` is in `statusCode`
      // and is not its name.
      for (const term of termsFor(type)) {
        const masked = await recorded(type, payloadFor(type), [term]);

        for (const [field, value] of Object.entries(KEPT[type])) {
          const expected = normalised(field) === normalised(term) ? REDACTED : value;
          expect(masked[field], `${type}.${field} under ${JSON.stringify(term)}`).toEqual(expected);
        }
      }
    });

    it.runIf(CONTAINERS[type].length > 0)(
      'still masks what the application put in each of its containers',
      async () => {
        const masked = await recorded(type, payloadFor(type), ['code']);

        for (const container of CONTAINERS[type]) {
          expect(masked[container], `${type}.${container}`).toEqual({
            code: REDACTED,
            otpCode: REDACTED,
            profile: { id: 'user-7', code: REDACTED },
          });
        }
      },
    );

    it.runIf(CONTAINERS[type].length > 0)(
      'masks a container whole when a term names it, as before',
      async () => {
        const masked = await recorded(type, payloadFor(type), CONTAINERS[type]);

        for (const container of CONTAINERS[type]) {
          expect(masked[container], `${type}.${container}`).toBe(REDACTED);
        }
        for (const [field, value] of Object.entries(KEPT[type])) {
          expect(masked[field], `${type}.${field}`).toEqual(value);
        }
      },
    );
  });

  it('masks a body field by the name the deployment configured', async () => {
    const masked = await recorded(
      'request',
      { ...KEPT.request, body: { phone: '+15550100', code: '123456', otpCode: '654321' } },
      ['code'],
    );

    expect(masked.body).toEqual({ phone: '+15550100', code: REDACTED, otpCode: REDACTED });
    expect(masked.statusCode).toBe(503);
  });

  it("masks a cache entry's key under `key`, which names it, and keeps the rest", async () => {
    // A reader hiding `session:<sid>` keys names the field, and still can.
    const masked = await recorded(
      'cache',
      { operation: 'set', key: 'session:abc', value: { key: 'k', code: '123456' }, duration: 1 },
      ['key', 'code'],
    );

    expect(masked.key).toBe(REDACTED);
    expect(masked.operation).toBe('set');
    expect(masked.value).toEqual({ key: REDACTED, code: REDACTED });
  });

  it("keeps an exception's request structure, and masks the body it carried", async () => {
    const masked = await recorded(
      'exception',
      {
        ...KEPT.exception,
        request: { method: 'POST', url: '/auth/otp', body: { code: '123456', note: 'x' } },
      },
      // `equest` would hide the body whole: see the structure rule below.
      ['ode', 'ethod', 'rl'],
    );

    expect(masked.code).toBe('E_UPSTREAM');
    expect(masked.request).toEqual({
      method: 'POST',
      url: '/auth/otp',
      body: { code: REDACTED, note: 'x' },
    });

    const named = await recorded(
      'exception',
      { ...KEPT.exception, request: { method: 'POST', url: '/a', body: {} } },
      ['method'],
    );
    expect(named.request).toEqual({ method: REDACTED, url: '/a', body: {} });
  });

  it("masks a GraphQL error's extensions, and keeps the error around them", async () => {
    const masked = await recorded(
      'graphql',
      {
        ...KEPT.graphql,
        errors: [
          {
            message: 'expired',
            path: ['verify'],
            locations: [{ line: 1, column: 2 }],
            extensions: { code: 'BAD_USER_INPUT', otpCode: '654321' },
          },
        ],
      },
      ['code', 'sage', 'line'],
    );

    expect(masked.errors).toEqual([
      {
        // The resolver's text, matched as data: `sage` ends `message`.
        message: REDACTED,
        path: ['verify'],
        // NestLens's: only a term naming it exactly reaches it.
        locations: [{ line: REDACTED, column: 2 }],
        extensions: { code: REDACTED, otpCode: REDACTED },
      },
    ]);
  });

  describe('a term inside the name of a structure NestLens builds', () => {
    // Before shapes, `error` masked all of `errors` and `req` all of an
    // exception's `request` (`quest` ends it, as `req` was once contained in it),
    // exception's `request`, so what a resolver or a client put beneath them
    // was hidden. It still is; only NestLens's own fields beneath come back.
    const errors = [
      {
        message: 'card 4242 declined for ada@example.test',
        path: ['charge', 0],
        locations: [{ line: 1, column: 2 }],
        extensions: { code: 'DECLINED', customer: 'cus_123' },
      },
    ];

    it("hides a GraphQL error's message and extensions under `error`, and keeps where it happened", async () => {
      const masked = await recorded('graphql', { ...KEPT.graphql, errors }, ['error']);

      expect(masked.errors).toEqual([
        {
          message: REDACTED,
          path: ['charge', 0],
          locations: [{ line: 1, column: 2 }],
          extensions: REDACTED,
        },
      ]);
    });

    it("hides an exception's request body under `quest`, and keeps its method and url", async () => {
      const masked = await recorded(
        'exception',
        { ...KEPT.exception, request: { method: 'POST', url: '/pay', body: { card: '4242' } } },
        ['quest'],
      );

      expect(masked.request).toEqual({ method: 'POST', url: '/pay', body: REDACTED });
    });

    it('hides a key the structure does not define, too', async () => {
      const masked = await recorded(
        'exception',
        { ...KEPT.exception, request: { method: 'POST', url: '/pay', headers: { a: 'b' } } },
        ['quest'],
      );

      expect(masked.request).toEqual({ method: 'POST', url: '/pay', headers: REDACTED });
    });

    it('still masks the whole structure under its exact name', async () => {
      const masked = await recorded('graphql', { ...KEPT.graphql, errors }, ['errors']);

      expect(masked.errors).toBe(REDACTED);
    });
  });

  it("keeps a GraphQL operation's N+1 warnings and field traces under the words they contain", async () => {
    const potentialN1 = [
      { field: 'codes', parentType: 'User', count: 12, suggestion: 'DataLoader' },
    ];
    const fieldTraces = [
      {
        path: 'Mutation.verify',
        parentType: 'Mutation',
        fieldName: 'verify',
        returnType: 'Result',
        startOffset: 10,
        duration: 5,
      },
    ];
    const masked = await recorded('graphql', { ...KEPT.graphql, potentialN1, fieldTraces }, [
      'type',
      'name',
      'count',
    ]);

    expect(masked.potentialN1).toEqual([{ ...potentialN1[0], count: REDACTED }]);
    expect(masked.fieldTraces).toEqual(fieldTraces);
  });

  it("masks a gate check's userId as the user's, under either term list", async () => {
    for (const config of [{ sensitiveParams: ['id'] }, { sensitiveUserFields: ['id'] }]) {
      const saved: Entry[] = [];
      const collector = new CollectorService(
        {
          saveBatch: async (entries: Entry[]) => {
            saved.push(...entries);
            return entries;
          },
          updateFamilyHash: async () => undefined,
        } as never,
        { enabled: true } as NestLensConfig,
        new DataMaskerService(config),
      );
      await collector.collect('gate', { ...KEPT.gate, userId: 42 } as never);
      await collector.flush();
      await collector.onModuleDestroy();

      expect((saved[0].payload as Record<string, unknown>).userId, JSON.stringify(config)).toBe(
        REDACTED,
      );
    }
  });

  it('masks an entry of a type it does not know, whatever the type is called', async () => {
    // `constructor` is on every object's prototype: read without an own-key
    // check, it handed the masker `Object` as a shape, and `name`, `length`
    // and `keys` came out as NestLens's own fields.
    const masked = await recorded(
      'constructor' as EntryType,
      { name: 'Ada', keys: 'k', length: 3, prototype: 'p', password: 'hunter2' },
      // `type` ends `prototype`: as data it is masked; read as
      // `Object.prototype`, a nested shape, it was NestLens's and was not.
      ['name', 'keys', 'length', 'type'],
    );

    expect(masked).toEqual({
      name: REDACTED,
      keys: REDACTED,
      length: REDACTED,
      prototype: REDACTED,
      password: REDACTED,
    });
  });

  it('masks user data nested under a field NestLens defines', async () => {
    // `context` is NestLens's name for a string; an object put there is still
    // the application's, and walked with every rule.
    const masked = await recorded(
      'exception',
      { name: 'Error', message: 'boom', context: { code: '123456', id: 'kept' } },
      ['code'],
    );

    expect(masked.context).toEqual({ code: REDACTED, id: 'kept' });
  });

  it('masks a top-level field NestLens does not define by name, as before', async () => {
    // A custom integration can hand the collector anything. A key no entry
    // type defines came from somewhere else, so it is treated as data.
    const masked = await recorded(
      'request',
      { ...KEPT.request, otpCode: '654321', extra: { code: '1' } },
      ['code'],
    );

    expect(masked.otpCode).toBe(REDACTED);
    expect(masked.extra).toEqual({ code: REDACTED });
  });
});

describe('guarantees that hold under the change', () => {
  const recordedWith = async (
    type: EntryType,
    payload: Record<string, unknown>,
    masker = new DataMaskerService(),
  ): Promise<Record<string, unknown>> => {
    const saved: Entry[] = [];
    const collector = new CollectorService(
      {
        save: async (entry: Entry) => {
          saved.push(entry);
          return entry;
        },
        saveBatch: async (entries: Entry[]) => {
          saved.push(...entries);
          return entries;
        },
        updateFamilyHash: async () => undefined,
      } as never,
      { enabled: true } as NestLensConfig,
      masker,
    );

    await collector.collect(type, payload as never);
    await collector.flush();
    await collector.onModuleDestroy();

    return saved[0].payload as Record<string, unknown>;
  };

  it("masks a request body's credentials (GHSA-6j6j-5mp3-j5hf)", async () => {
    const masked = await recordedWith('request', {
      ...KEPT.request,
      body: { email: 'a@b.test', password: 'hunter2', nested: { accessToken: 'tok' } },
    });

    expect(masked.body).toEqual({
      email: 'a@b.test',
      password: REDACTED,
      nested: { accessToken: REDACTED },
    });
  });

  it("masks the query string inside a request's url and an outgoing call's path", async () => {
    const request = await recordedWith('request', {
      ...KEPT.request,
      url: '/reset?token=abc123&page=2',
      path: '/reset',
    });
    const outgoing = await recordedWith('http-client', {
      ...KEPT['http-client'],
      url: 'https://api.test/v1?api_key=SECRET123',
      path: '/v1?api_key=SECRET123',
    });

    expect(request.url).toBe(`/reset?token=${encodeURIComponent(REDACTED)}&page=2`);
    expect(JSON.stringify(outgoing)).not.toContain('SECRET123');
  });

  it("masks an outgoing call's request and response bodies", async () => {
    const masked = await recordedWith('http-client', {
      ...KEPT['http-client'],
      requestBody: { password: 'hunter2' },
      responseBody: { access_token: 'tok_live' },
    });

    expect(masked.requestBody).toEqual({ password: REDACTED });
    expect(masked.responseBody).toEqual({ access_token: REDACTED });
  });

  it("masks a request's headers by header name", async () => {
    const masked = await recordedWith(
      'request',
      { ...KEPT.request, headers: { authorization: 'Bearer x', accept: '*/*' } },
      new DataMaskerService({ sensitiveParams: ['code'] }),
    );

    expect(masked.headers).toEqual({ authorization: REDACTED, accept: '*/*' });
  });

  it('sanitises an exception stack in production', async () => {
    const previous = process.env.NODE_ENV;
    process.env.NODE_ENV = 'production';
    try {
      const masked = await recordedWith(
        'exception',
        {
          name: 'Error',
          message: 'boom',
          stack: 'Error: boom\n    at handler (/srv/app/dist/main.js:1:2)',
        },
        new DataMaskerService({ sensitiveParams: ['tack'] }),
      );

      expect(masked.stack).toBe('Error: boom\n    at handler (...)');
    } finally {
      process.env.NODE_ENV = previous;
    }
  });

  it('takes a subtree the GraphQL watcher already sanitised at its word', async () => {
    const variables = markSanitized({ password: 'already-masked-upstream' });
    const masked = await recordedWith('graphql', { ...KEPT.graphql, variables });

    expect(masked.variables).toBe(variables);
  });
});

describe("a 503 under `sensitiveParams: ['code']`, end to end", () => {
  const original = global.fetch;

  afterEach(() => {
    global.fetch = original;
  });

  it('is stored with its status, tagged ERROR and announced to a failures webhook', async () => {
    const posted: string[] = [];
    global.fetch = (async (url: string) => {
      posted.push(String(url));
      return { ok: true, status: 200 } as Response;
    }) as unknown as typeof fetch;

    const config: NestLensConfig = {
      enabled: true,
      security: { dataMasking: { sensitiveParams: COMMON_TERMS } },
      alerting: { enabled: true, webhooks: [{ url: WEBHOOK, events: 'failures' }] },
    };
    const storage = new MemoryStorage({ maxEntries: 100 });
    await storage.initialize();

    const moduleRef = await Test.createTestingModule({
      providers: [
        CollectorService,
        AlertingService,
        TagService,
        FamilyHashService,
        { provide: STORAGE, useValue: storage },
        { provide: NESTLENS_CONFIG, useValue: config },
        {
          provide: DataMaskerService,
          useValue: new DataMaskerService({ ...config.security?.dataMasking }),
        },
      ],
    }).compile();

    const collector = moduleRef.get(CollectorService);
    const alerting = moduleRef.get(AlertingService);
    alerting.onModuleInit();

    await collector.collect('request', {
      ...KEPT.request,
      query: {},
      params: {},
      headers: {},
      body: { code: '123456' },
    } as never);
    await collector.flush();
    await new Promise((resolve) => setTimeout(resolve, 20));

    const [stored] = await storage.find({ type: 'request' });
    const payload = stored.payload as Record<string, unknown>;

    expect(payload.statusCode).toBe(503);
    expect(payload.body).toEqual({ code: REDACTED });
    expect(stored.tags).toContain('ERROR');
    expect(posted).toEqual([WEBHOOK]);

    alerting.onModuleDestroy();
    await collector.onModuleDestroy();
    await moduleRef.close();
  });
});

describe('sensitiveUserFields, on the user objects an entry records', () => {
  const recordedUser = async (
    type: 'request' | 'graphql',
    user: Record<string, unknown>,
    sensitiveUserFields: MaskingTerms | undefined,
    body: Record<string, unknown> = {},
  ): Promise<Record<string, unknown>> => {
    const saved: Entry[] = [];
    const collector = new CollectorService(
      {
        save: async (entry: Entry) => entry,
        saveBatch: async (entries: Entry[]) => {
          saved.push(...entries);
          return entries;
        },
        updateFamilyHash: async () => undefined,
      } as never,
      { enabled: true } as NestLensConfig,
      new DataMaskerService({ sensitiveUserFields }),
    );

    const payload =
      type === 'request'
        ? { ...KEPT.request, user, body }
        : { ...KEPT.graphql, user, variables: body };
    await collector.collect(type, payload as never);
    await collector.flush();
    await collector.onModuleDestroy();

    return saved[0].payload as Record<string, unknown>;
  };

  const USER = {
    id: 7,
    name: 'Ada',
    email: 'ada@example.test',
    phone: '+15550100',
    nickname: 'ada',
    passwordHash: 'h',
    profile: { phone: '+15550101' },
  };

  it.each(['request', 'graphql'] as const)(
    "masks the configured terms in a %s's user, at any depth",
    async (type) => {
      const masked = await recordedUser(type, USER, ['phone', 'email', 'nickname']);

      expect(masked.user).toEqual({
        id: 7,
        name: 'Ada',
        email: REDACTED,
        phone: REDACTED,
        nickname: REDACTED,
        passwordHash: REDACTED,
        profile: { phone: REDACTED },
      });
    },
  );

  it('keeps the defaults when nothing is configured', async () => {
    const masked = await recordedUser('request', USER, undefined);

    expect(masked.user).toMatchObject({ email: USER.email, passwordHash: REDACTED });
  });

  it('applies only the named terms under { replace }, and the body and query terms still', async () => {
    const masked = await recordedUser(
      'request',
      { ...USER, hashedPassword: 'h2', apiKey: 'k' },
      { replace: ['phone'] },
    );

    // `hashedPassword` and `apiKey` are default user fields, and contain the
    // body and query terms `password` and `apikey`, which still apply.
    expect(masked.user).toMatchObject({
      phone: REDACTED,
      email: USER.email,
      hashedPassword: REDACTED,
      apiKey: REDACTED,
    });
  });

  it('applies the user-field terms to the user, not to the rest of the payload', async () => {
    const masked = await recordedUser('request', USER, ['phone'], { phone: '+15550199' });

    expect(masked.body).toEqual({ phone: '+15550199' });
  });
});

describe('structure a watcher builds inside a container', () => {
  it("keeps a dropped value's size under a term it only contains", async () => {
    const { capturePayload } = await import('../../watchers/capture-payload');
    const value = { note: 'x'.repeat(100) };
    const data = capturePayload(value, 10);
    const saved: Entry[] = [];
    const collector = new CollectorService(
      {
        saveBatch: async (entries: Entry[]) => {
          saved.push(...entries);
          return entries;
        },
        updateFamilyHash: async () => undefined,
      } as never,
      { enabled: true } as NestLensConfig,
      new DataMaskerService({ sensitiveParams: ['ize', 'cated'] }),
    );

    await collector.collect('job', { ...KEPT.job, data, result: { size: 3 } } as never);
    await collector.flush();
    await collector.onModuleDestroy();

    const payload = saved[0].payload as Record<string, unknown>;
    expect(payload.data).toEqual({ _truncated: true, _size: JSON.stringify(value).length });
    // The same names, written by the application, are its own.
    expect(payload.result).toEqual({ size: REDACTED });
  });
});
