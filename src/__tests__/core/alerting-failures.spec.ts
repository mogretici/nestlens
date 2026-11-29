/**
 * Telling a webhook to announce what went wrong.
 *
 * `events` was a list of entry types, and the thing a destination is usually
 * for — *failures* — needed a list per type plus an entry filter that knows the
 * shape of each payload. An application reported reaching that at a hundred
 * lines of configuration, and the ordering it depends on is stated nowhere but
 * in the collector's source.
 */
import { describe, it, expect } from 'vitest';
import { Subject } from 'rxjs';
import { AlertingService } from '../../core/alerting.service';
import { CollectorService } from '../../core/collector.service';
import { AlertingEvents, NestLensConfig } from '../../nestlens.config';
import { Entry } from '../../types';

const WEBHOOK = 'http://alerts.test/hook';

const announced = async (events: AlertingEvents, entry: Entry): Promise<boolean> => {
  const posted: string[] = [];
  const original = global.fetch;
  global.fetch = (async (url: string) => {
    posted.push(String(url));
    return { ok: true, status: 200 } as Response;
  }) as unknown as typeof fetch;

  const stream = new Subject<Entry>();
  const service = new AlertingService(
    { entryStream$: stream.asObservable() } as unknown as CollectorService,
    {
      alerting: { enabled: true, webhooks: [{ url: WEBHOOK, events }] },
    } as unknown as NestLensConfig,
  );

  service.onModuleInit();
  stream.next(entry);
  await new Promise((resolve) => setTimeout(resolve, 20));
  service.onModuleDestroy();
  global.fetch = original;

  return posted.length > 0;
};

const entry = (type: string, payload: Record<string, unknown>, id = 1): Entry =>
  ({ id, type, payload }) as unknown as Entry;

describe("events: 'failures'", () => {
  it.each([
    ['an exception', entry('exception', { name: 'Error', message: 'boom' }), true],
    [
      'an exception a request was answered with a 5xx for',
      entry('exception', { name: 'Error', message: 'boom', status: 503 }),
      true,
    ],
    [
      'an exception a request was answered with a 4xx for',
      entry('exception', { name: 'BadRequestException', message: 'Bad Request', status: 400 }),
      false,
    ],
    ['a request that failed', entry('request', { statusCode: 503, path: '/a' }), true],
    ['an operation that failed', entry('graphql', { hasErrors: true, statusCode: 500 }), true],
    ['a job that failed', entry('job', { status: 'failed', name: 'email' }), true],
    ['a schedule that failed', entry('schedule', { status: 'failed', name: 'nightly' }), true],
    ['an error log', entry('log', { level: 'error', message: 'x' }), true],
    ['a fatal log', entry('log', { level: 'fatal', message: 'x' }), true],
    ['a request that worked', entry('request', { statusCode: 200, path: '/a' }), false],
    ['a request the caller got wrong', entry('request', { statusCode: 404, path: '/a' }), false],
    ['a query the caller got wrong', entry('graphql', { hasErrors: true, statusCode: 400 }), false],
    ['an operation that worked', entry('graphql', { hasErrors: false, statusCode: 200 }), false],
    ['a job that completed', entry('job', { status: 'completed', name: 'email' }), false],
    ['an ordinary log line', entry('log', { level: 'info', message: 'x' }), false],
    ['a query', entry('query', { query: 'SELECT 1', duration: 2 }), false],
  ])('%s: announced = %s', async (_name, candidate, expected) => {
    expect(await announced('failures', candidate)).toBe(expected);
  });

  it('leaves a list of types working as it did', async () => {
    expect(await announced(['query'], entry('query', { query: 'SELECT 1', duration: 2 }))).toBe(
      true,
    );
    expect(await announced(['query'], entry('exception', { name: 'Error', message: 'x' }))).toBe(
      false,
    );
  });

  it('still defaults to exceptions', async () => {
    const posted: string[] = [];
    const original = global.fetch;
    global.fetch = (async (url: string) => {
      posted.push(String(url));
      return { ok: true, status: 200 } as Response;
    }) as unknown as typeof fetch;

    const stream = new Subject<Entry>();
    const service = new AlertingService(
      { entryStream$: stream.asObservable() } as unknown as CollectorService,
      { alerting: { enabled: true, webhooks: [{ url: WEBHOOK }] } } as unknown as NestLensConfig,
    );
    service.onModuleInit();
    stream.next(entry('exception', { name: 'Error', message: 'boom' }));
    await new Promise((resolve) => setTimeout(resolve, 20));
    service.onModuleDestroy();
    global.fetch = original;

    expect(posted).toEqual([WEBHOOK]);
  });
});

/**
 * A failed HTTP request is recorded twice — its `request` entry and the
 * `exception` it ended in — and both are failures. Announced one each, every
 * 5xx paged twice.
 */
describe("events: 'failures', for an HTTP request that failed", () => {
  const failedRequest = (requestId: string, id: number): Entry =>
    ({
      id,
      type: 'request',
      requestId,
      payload: { method: 'GET', path: '/orders', statusCode: 500 },
    }) as unknown as Entry;
  const itsException = (requestId: string, id: number, message = 'boom'): Entry =>
    ({
      id,
      type: 'exception',
      requestId,
      payload: {
        name: 'Error',
        message,
        status: 500,
        context: 'HTTP',
        request: { method: 'GET', url: '/orders' },
      },
    }) as unknown as Entry;

  const posted = async (
    entries: Entry[],
    events: AlertingEvents = 'failures',
    throttleMs = 0,
  ): Promise<string[]> => {
    const bodies: string[] = [];
    const original = global.fetch;
    global.fetch = (async (_url: string, init: { body: string }) => {
      bodies.push(init.body);
      return { ok: true, status: 200 } as Response;
    }) as unknown as typeof fetch;

    const stream = new Subject<Entry>();
    const service = new AlertingService(
      { entryStream$: stream.asObservable() } as unknown as CollectorService,
      {
        alerting: { enabled: true, webhooks: [{ url: WEBHOOK, events, throttleMs }] },
      } as unknown as NestLensConfig,
    );

    service.onModuleInit();
    for (const candidate of entries) stream.next(candidate);
    await new Promise((resolve) => setTimeout(resolve, 20));
    service.onModuleDestroy();
    global.fetch = original;

    return bodies;
  };

  it('is announced once, by its exception, when that arrives first', async () => {
    const bodies = await posted([itsException('r1', 1), failedRequest('r1', 2)]);

    expect(bodies).toHaveLength(1);
    expect(JSON.parse(bodies[0]).event).toBe('exception');
  });

  it('is announced once when its request arrives first', async () => {
    expect(await posted([failedRequest('r1', 1), itsException('r1', 2)])).toHaveLength(1);
  });

  it('is still one failure when the throttle held its exception back', async () => {
    const bodies = await posted(
      [
        itsException('r1', 1),
        failedRequest('r1', 2),
        itsException('r2', 3),
        failedRequest('r2', 4),
      ],
      'failures',
      60_000,
    );

    expect(bodies).toHaveLength(1);
  });

  it('announces two requests that failed apart', async () => {
    const bodies = await posted([
      itsException('r1', 1),
      failedRequest('r1', 2),
      itsException('r2', 3, 'other'),
      failedRequest('r2', 4),
    ]);

    expect(bodies).toHaveLength(2);
  });

  it('announces a request whose exception was never recorded', async () => {
    expect(await posted([failedRequest('r1', 1)])).toHaveLength(1);
  });

  it('leaves a list that names both types announcing both', async () => {
    const bodies = await posted(
      [itsException('r1', 1), failedRequest('r1', 2)],
      ['exception', 'request'],
    );

    expect(bodies).toHaveLength(2);
  });
});

/**
 * A GraphQL operation is answered 200 whatever its resolvers did, and each
 * error a resolver threw is an `exception` entry beside the operation's
 * `graphql` entry, under the same request id.
 */
describe("events: 'failures', for a GraphQL operation", () => {
  const resolverError = (requestId: string, id: number, message: string, status: number): Entry =>
    ({
      id,
      type: 'exception',
      requestId,
      payload: { name: 'Error', message, status, context: `GraphQL query Orders ${message}` },
    }) as unknown as Entry;
  const failedOperation = (requestId: string, id: number): Entry =>
    ({
      id,
      type: 'graphql',
      requestId,
      payload: { operationName: 'Orders', hasErrors: true, statusCode: 500 },
    }) as unknown as Entry;

  const posted = async (entries: Entry[]): Promise<string[]> => {
    const bodies: string[] = [];
    const original = global.fetch;
    global.fetch = (async (_url: string, init: { body: string }) => {
      bodies.push(init.body);
      return { ok: true, status: 200 } as Response;
    }) as unknown as typeof fetch;

    const stream = new Subject<Entry>();
    const service = new AlertingService(
      { entryStream$: stream.asObservable() } as unknown as CollectorService,
      {
        alerting: {
          enabled: true,
          webhooks: [{ url: WEBHOOK, events: 'failures', throttleMs: 0 }],
        },
      } as unknown as NestLensConfig,
    );

    service.onModuleInit();
    for (const candidate of entries) stream.next(candidate);
    await new Promise((resolve) => setTimeout(resolve, 20));
    service.onModuleDestroy();
    global.fetch = original;

    return bodies;
  };

  it('is announced once when two of its resolvers failed', async () => {
    const bodies = await posted([
      resolverError('r1', 1, 'first', 500),
      resolverError('r1', 2, 'second', 500),
    ]);

    expect(bodies).toHaveLength(1);
    expect(bodies[0]).toContain('first');
  });

  it('is announced once with an operation entry that failed as well', async () => {
    expect(
      await posted([resolverError('r1', 1, 'first', 500), failedOperation('r1', 2)]),
    ).toHaveLength(1);
  });

  it('is announced by its failure, a refusal beside it not counting', async () => {
    const bodies = await posted([
      resolverError('r1', 1, 'refused', 401),
      resolverError('r1', 2, 'failed', 500),
    ]);

    expect(bodies).toHaveLength(1);
    expect(bodies[0]).toContain('failed');
  });

  it('is not announced for a refusal alone', async () => {
    expect(await posted([resolverError('r1', 1, 'refused', 403)])).toEqual([]);
  });
});

/**
 * Nest's `ExceptionsHandler` logs every 5xx it answers at `error`, and an
 * application's catch-all filter usually does too. Recorded through the
 * application's logger, under the request's id, that line paged a second
 * time for one failure.
 */
describe("events: 'failures', for an error logged by a request", () => {
  const errorLine = (requestId: string | undefined, id: number, message: string): Entry =>
    ({ id, type: 'log', requestId, payload: { level: 'error', message } }) as unknown as Entry;
  const itsException = (requestId: string, id: number): Entry =>
    ({
      id,
      type: 'exception',
      requestId,
      payload: { name: 'Error', message: 'boom', status: 500 },
    }) as unknown as Entry;

  const posted = async (entries: Entry[]): Promise<string[]> => {
    const bodies: string[] = [];
    const original = global.fetch;
    global.fetch = (async (_url: string, init: { body: string }) => {
      bodies.push(init.body);
      return { ok: true, status: 200 } as Response;
    }) as unknown as typeof fetch;

    const stream = new Subject<Entry>();
    const service = new AlertingService(
      { entryStream$: stream.asObservable() } as unknown as CollectorService,
      {
        alerting: {
          enabled: true,
          webhooks: [{ url: WEBHOOK, events: 'failures', throttleMs: 0 }],
        },
      } as unknown as NestLensConfig,
    );

    service.onModuleInit();
    for (const candidate of entries) stream.next(candidate);
    await new Promise((resolve) => setTimeout(resolve, 20));
    service.onModuleDestroy();
    global.fetch = original;

    return bodies;
  };

  it('is one failure with the exception the request ended in', async () => {
    expect(await posted([itsException('r1', 1), errorLine('r1', 2, 'boom')])).toHaveLength(1);
  });

  it('is announced once when it is the only failure of its request', async () => {
    expect(
      await posted([errorLine('r1', 1, 'cache down'), errorLine('r1', 2, 'cache still down')]),
    ).toHaveLength(1);
  });

  it('is announced line by line outside a request', async () => {
    expect(
      await posted([errorLine(undefined, 1, 'cron failed'), errorLine(undefined, 2, 'again')]),
    ).toHaveLength(2);
  });
});
