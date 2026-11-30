import {
  ArgumentsHost,
  Catch,
  ExceptionFilter,
  HttpException,
  Inject,
  Injectable,
  OnModuleInit,
} from '@nestjs/common';
import { ApplicationConfig, BaseExceptionFilter, HttpAdapterHost } from '@nestjs/core';
import type { Observable } from 'rxjs';
import { isNestLensRequest } from '../api/route-path';
import { CollectorService } from '../core/collector.service';
import { ExceptionWatcherConfig, NestLensConfig, NESTLENS_CONFIG } from '../nestlens.config';
import { ExceptionEntry, NestLensRequest } from '../types';
import { resolveWatcherConfig } from './watcher-config';
import { FILTER_CATCH_EXCEPTIONS_KEY } from '../core/nest-metadata-keys';
import { ReportsWatcherStatus, WatcherStatus, switchedOff, watcherDocs } from './watcher-status';
import { describeThrown, thrownMaskingFor } from './thrown-value';
import { currentRequestId } from '../core/request-context';
import { captureHttpBody, capturePayload } from './capture-payload';
import { CaptureOption, notCaptured } from './not-captured';
import { describeMessage } from './message-context';
import { sentStatus } from './answered-status';

/** What a microservice or gateway handler was handling when it threw. */
export type ExceptionOrigin = NonNullable<ExceptionEntry['payload']['origin']>;

/** As much of a message's data as an exception records with it. */
const ORIGIN_DATA_BYTES = 64 * 1024;

/**
 * The messages whose exception has been recorded, by the object the transport
 * created for each one.
 *
 * Two paths see an exception in a message handler: the message watcher's
 * interceptor, which every handler has, and this filter, which Nest gives to
 * a microservice only where it applies global filters to it — a standalone
 * one, or a hybrid one connected with `inheritAppConfig: true`. The second
 * also sees what a guard throws, the first does not. Keyed by the message
 * rather than by the thrown value: one exception object thrown from a
 * constant is a new exception every time.
 */
const recordedMessages = new WeakSet<object>();

/**
 * The exception recorded for each HTTP request: one entry per request.
 */
const recordedForRequest = new WeakMap<object, unknown>();

/**
 * What the request watcher saw a handler, an interceptor or a pipe throw,
 * before any filter ran, and that is not recorded yet — with the exception a
 * filter of NestLens's was handed in its place, once one has been. See
 * `noteHttp`.
 */
interface Noted {
  readonly exception: unknown;
  readonly replaced?: unknown;
}

const notedForRequest = new WeakMap<object, Noted>();

/**
 * For a transport whose context is not an object — `undefined`, a string —
 * there is no message to key by, so the interceptor leaves the thrown value
 * here and the filter, which Nest runs after it for the same message, takes
 * it back. Taken, not kept: one exception object thrown from a constant by
 * two messages is two exceptions. A thrown primitive is held until the next
 * turn of the event loop, by which time the filter has run or never will.
 */
const pendingThrown = new WeakSet<object>();
/** Thrown primitives by their text, counted: two messages may throw the same string. */
const pendingPrimitives = new Map<string, number>();

const primitiveKey = (thrown: unknown): string => `${typeof thrown}:${String(thrown)}`;

const leavePending = (thrown: unknown): void => {
  if (typeof thrown === 'object' && thrown !== null) {
    pendingThrown.add(thrown);
    return;
  }
  const key = primitiveKey(thrown);
  const count = pendingPrimitives.get(key) ?? 0;
  pendingPrimitives.set(key, count + 1);
  if (count === 0) setImmediate(() => pendingPrimitives.delete(key)).unref();
};

/** Whether the interceptor already recorded this, taking the mark if so. */
const takePending = (thrown: unknown): boolean => {
  if (typeof thrown === 'object' && thrown !== null) return pendingThrown.delete(thrown);
  const key = primitiveKey(thrown);
  const count = pendingPrimitives.get(key) ?? 0;
  if (count === 0) return false;
  if (count === 1) pendingPrimitives.delete(key);
  else pendingPrimitives.set(key, count - 1);
  return true;
};

/** The Nest classes that answer for a microservice and a gateway, loaded when one fails. */
interface ContextFilter {
  catch(exception: unknown, host: ArgumentsHost): Observable<unknown> | void;
}

/**
 * Records an exception and then answers exactly as Nest would have.
 *
 * It used to write its own response, and the two did not agree. Nest's
 * `BaseExceptionFilter` recognises the errors the `http-errors` package creates
 * — an `Error` carrying `status`, `statusCode` and `expose`, which is what
 * body-parser, serve-static and a great many middlewares raise — and answers
 * with the status they carry. This answered 500 to all of them, and put the
 * thrown message in the body where Nest deliberately does not. Measured on one
 * application with the watcher and one without:
 *
 * ```text
 * without   413  {"statusCode":413,"message":"request entity too large"}
 * with      500  {"statusCode":500,"message":"request entity too large",
 *                 "error":"Internal Server Error"}
 * ```
 *
 * A payload-too-large became an internal error, and the internal message of
 * every other unknown failure reached the client. Installing a debugging tool
 * must not change what the application it is watching answers.
 *
 * So the response is Nest's own, by inheritance rather than by imitation: the
 * next thing Nest changes about it changes here too.
 */
/** A class named in `@Catch()`. */
type ExceptionType = abstract new (...args: never[]) => unknown;

/** What reaches NestLens past a filter that takes everything of its kind, by `instanceof`. */
const catchAllReason = ({ name, catches }: { name: string; catches: ExceptionType[] }): string => {
  const before = "is tried before NestLens's filter";

  if (catches.length === 0)
    return `${name} catches every exception and ${before}, so none reaches it.`;
  if (catches.includes(Object)) {
    return `${name} catches every Error and every object thrown, and ${before}, so only a thrown primitive (a string, a number, null) reaches it.`;
  }

  return `${name} catches every Error and ${before}, so only a throw that is not an Error reaches it.`;
};

/**
 * What is recorded past a filter of the application's that is tried first,
 * when the request watcher is on: it records what a handler, an interceptor
 * or a pipe throws before any filter runs. What is thrown before a handler
 * runs reaches no interceptor.
 */
const recordedPastReason = (name: string, taken: string): string =>
  `${name} takes ${taken} before NestLens's filter. An exception a handler, an interceptor or a pipe throws is recorded by the request watcher; one thrown before a handler runs — by a guard or a middleware, or for a route that does not exist — reaches ${name} alone and is not recorded.`;

const takenBy = (catches: ExceptionType[]): string => {
  if (catches.length === 0) return 'every exception';
  if (catches.includes(Object)) return 'every Error and every object thrown';
  if (catches.includes(Error)) return 'every Error';
  return catches.map((type) => type.name).join(', ');
};

@Catch()
@Injectable()
export class ExceptionWatcher
  extends BaseExceptionFilter
  implements ExceptionFilter, OnModuleInit, ReportsWatcherStatus
{
  private readonly config: ExceptionWatcherConfig;
  /**
   * The global filters the routes were built with. Nest hands each route its
   * filters when it registers the routes, ahead of `onModuleInit`; one added
   * with `useGlobalFilters()` after that is in the live list and handles
   * nothing — measured on Express and Fastify.
   */
  private routedFilters?: readonly ExceptionFilter[];
  /** Nest's filters for the contexts that are not HTTP, made at their first exception. */
  private readonly contextFilters = new Map<string, ContextFilter>();
  private readonly originData: Record<ExceptionOrigin['type'], CaptureOption>;
  /** The request watcher's say over a request's body, which this records too. */
  private readonly requestBody: CaptureOption & { maxBytes?: number };

  constructor(
    private readonly collector: CollectorService,
    @Inject(NESTLENS_CONFIG)
    private readonly nestlensConfig: NestLensConfig,
    protected readonly httpAdapterHost: HttpAdapterHost,
    private readonly applicationConfig: ApplicationConfig,
  ) {
    super(httpAdapterHost.httpAdapter);
    const watcherConfig = nestlensConfig.watchers?.exception;
    this.config = resolveWatcherConfig(watcherConfig);
    const request = resolveWatcherConfig(nestlensConfig.watchers?.request);
    this.requestBody = {
      option: 'watchers.request.captureBody',
      on: request.captureBody !== false,
      maxBytes: request.maxBodySize,
    };
    // The data of a message or an event is the handler's watcher's to keep or
    // leave out, whichever path records its exception.
    this.originData = {
      message: {
        option: 'watchers.message.captureData',
        on: resolveWatcherConfig(nestlensConfig.watchers?.message).captureData !== false,
      },
      websocket: {
        option: 'watchers.websocket.captureData',
        on: resolveWatcherConfig(nestlensConfig.watchers?.websocket).captureData !== false,
      },
    };
  }

  /**
   * Which exceptions reach this filter, read from Nest's own list.
   *
   * Nest tries global filters last-registered first and gives an exception to
   * the first whose `@Catch()` matches. Measured on Express and Fastify: a
   * catch-all passed to `app.useGlobalFilters()`, or provided as `APP_FILTER`
   * in a module imported after NestLens, took every exception and nothing was
   * recorded, while this said `recording`. `@Catch(Error)` and `@Catch(Object)`
   * are catch-alls as well: Nest matches by `instanceof`, so they take every
   * HttpException too, and only a throw that is not an Error gets past them. Filters on a
   * controller or a method are not in the list, and are not counted here.
   */
  watcherStatus(): WatcherStatus {
    if (!this.config.enabled) return switchedOff(watcherDocs('watchers/exception'));

    const docs = watcherDocs('watchers/exception#exception-filters-integration');
    const ahead = this.filtersAhead();
    const catchAll = ahead.find(
      ({ catches }) => catches.length === 0 || catches.includes(Error) || catches.includes(Object),
    );

    if (ahead.length > 0 && this.requestWatcherRecords()) {
      const first = catchAll ?? ahead[0];
      return {
        state: 'recording',
        reason: recordedPastReason(first.name, takenBy(first.catches)),
        docs,
      };
    }

    if (catchAll) {
      return {
        state: 'waiting',
        reason: catchAllReason(catchAll),
        docs,
      };
    }

    if (ahead.length > 0) {
      const taken = ahead.map(
        ({ name, catches }) => `${catches.map((type) => type.name).join(', ')} (${name})`,
      );
      return {
        state: 'recording',
        reason: `Installed as a global exception filter for HTTP handlers, except for ${taken.join('; ')}, handled first by the application's filter.`,
        docs,
      };
    }

    return {
      state: 'recording',
      reason: 'Installed as a global exception filter for HTTP handlers.',
      docs,
    };
  }

  onModuleInit(): void {
    this.routedFilters = [...this.globalFilters()];
  }

  /** Whether the request watcher is on, and records what a handler throws. */
  private requestWatcherRecords(): boolean {
    return resolveWatcherConfig(this.nestlensConfig.watchers?.request).enabled;
  }

  /**
   * Nest's global filters. A standalone application context has none, and on
   * NestJS 9 no `ApplicationConfig` either: the token is provided as
   * `undefined`, and reading the list off it stopped the context starting.
   */
  private globalFilters(): readonly ExceptionFilter[] {
    return this.applicationConfig?.getGlobalFilters() ?? [];
  }

  /** The global filters Nest tries before this one, nearest first. */
  private filtersAhead(): { name: string; catches: ExceptionType[] }[] {
    const globals = this.routedFilters ?? this.globalFilters();
    const own = globals.findIndex((filter) => filter instanceof ExceptionWatcher);
    if (own < 0) return [];

    const described = (type: Function): { name: string; catches: ExceptionType[] } => ({
      name: type.name,
      catches:
        (Reflect.getMetadata(FILTER_CATCH_EXCEPTIONS_KEY, type) as ExceptionType[] | undefined) ??
        [],
    });

    // A request- or transient-scoped `APP_FILTER` is made per request and kept
    // apart from the list above. Nest appends those to it before reversing, so
    // they are tried ahead of every global filter, the last registered first.
    const scoped = (this.applicationConfig?.getGlobalRequestFilters?.() ?? [])
      .map((wrapper) => wrapper.metatype)
      .filter((type): type is Function => typeof type === 'function')
      .reverse();

    return [
      ...scoped.map(described),
      ...globals
        .slice(own + 1)
        .reverse()
        .map((filter) => described(filter.constructor)),
    ];
  }

  /**
   * `unknown`, not `Error`: an application can throw a string, a bare object or
   * `null`, and Nest hands all of them here exactly as they were thrown. The
   * old signature was a promise the runtime does not keep, and reading
   * `.name` off `null` under it took the process down.
   *
   * A microservice's exception is recorded and then answered as Nest answers
   * it. It used to be rethrown, which is not a filter's answer in that
   * context: Nest 12 turned it into "Internal server error" and Nest 9 sent
   * the thrown value itself, so an `RpcException` meant for the caller —
   * `{ code: 'E_NOPE', message: 'nope' }` — never reached it in an
   * application connected with `inheritAppConfig: true`. A gateway gets no
   * global filter, so this is reached there only from `@UseFilters()`;
   * it answers as Nest would, and the WebSocket watcher records.
   */
  catch(exception: unknown, host: ArgumentsHost): Observable<unknown> | void {
    const contextType = host.getType<string>();

    if (contextType === 'rpc') {
      this.recordFromRpcHost(exception, host);
      return (
        this.filterAfter(exception) ??
        this.contextFilter('@nestjs/microservices', 'BaseRpcExceptionFilter')
      ).catch(exception, host);
    }

    if (contextType === 'ws') {
      return this.contextFilter('@nestjs/websockets', 'BaseWsExceptionFilter').catch(
        exception,
        host,
      );
    }

    // The answer goes out through the HTTP adapter, which any other context
    // does not have. GraphQL errors are recorded by the GraphQL watcher; what
    // answers one is the application's filter, if Nest would have chosen one
    // — commonly a `GraphQLError` carrying its message and code — and the
    // exception itself, rethrown, if not, which is what Nest does without a
    // filter.
    if (contextType !== 'http') {
      const next = this.filterAfter(exception);
      if (next) return next.catch(exception, host) as Observable<unknown> | void;
      throw exception;
    }

    const ctx = host.switchToHttp();
    const request = ctx.getRequest<NestLensRequest>();
    const response = ctx.getResponse<unknown>();

    // Guard against undefined request or response
    if (!request || !response) {
      throw exception;
    }

    if (this.handOver(exception, request)) return this.answer(exception, host);

    try {
      return this.answer(exception, host);
    } finally {
      // After the answer, so the entry carries the status that went out.
      this.recordHttp(exception, request, sentStatus(response));
    }
  }

  /**
   * Notes what a handler, an interceptor or a pipe threw, before any filter
   * runs. Called by the request watcher.
   *
   * Noted, not recorded: an interceptor of the application's that wraps the
   * request watcher may map it to another exception — Nest's documentation
   * turns errors into a `BadGatewayException` — and the filter is then handed
   * that one, which is what the client is answered with. Recording both put
   * two entries on one request. The request watcher records one once the
   * answer is out ({@link settleHttp}): the exception the filter was handed,
   * with this one as its cause, or this one if no filter of NestLens's was
   * reached — an application filter tried first took it.
   */
  noteHttp(exception: unknown, request: NestLensRequest): void {
    if (!this.config.enabled || recordedForRequest.has(request)) return;
    notedForRequest.set(request, { exception });
  }

  /**
   * Records the exception noted for this request, with the status its answer
   * went out with. Called by the request watcher once the answer is out, or
   * once it has stopped waiting for one.
   */
  settleHttp(request: NestLensRequest, status: number): void {
    const noted = notedForRequest.get(request);
    if (!noted) return;

    notedForRequest.delete(request);
    this.recordHttpOnce(noted.exception, request, noted.replaced, status);
  }

  /**
   * Leaves the exception this filter was handed to the request watcher, when
   * it noted one for the request: it is waiting for the answer, and records
   * the exception with the status that went out. Whatever it noted becomes
   * the cause when it is another exception.
   */
  private handOver(exception: unknown, request: NestLensRequest): boolean {
    const noted = notedForRequest.get(request);
    if (!noted) return false;

    notedForRequest.set(request, {
      exception,
      replaced: noted.exception === exception ? undefined : noted.exception,
    });
    return true;
  }

  /**
   * Records an exception an HTTP request ended in that the request watcher
   * did not see: a guard's or a middleware's, which reach no interceptor, or
   * any with the request watcher off. `status` is what was answered, when the
   * answer went out before this is called.
   */
  private recordHttp(exception: unknown, request: NestLensRequest, status?: number): void {
    this.recordHttpOnce(exception, request, undefined, status);
  }

  private recordHttpOnce(
    exception: unknown,
    request: NestLensRequest,
    replaced: unknown,
    answered: number | undefined,
  ): void {
    if (!this.config.enabled || recordedForRequest.has(request)) return;

    // Skip NestLens's own traffic — dashboard, API and event stream.
    if (
      isNestLensRequest(
        this.getRequestPath(request),
        this.nestlensConfig.path,
        this.applicationConfig?.getGlobalPrefix(),
      )
    ) {
      return;
    }

    // Described before anything is read off it: an application may throw a
    // string, a bare object or `null`, and all three reach here as-is.
    const thrown = describeThrown(exception, thrownMaskingFor(this.nestlensConfig));
    if (this.config.ignoreExceptions?.includes(thrown.name)) return;

    recordedForRequest.set(request, exception);
    const requestId = request.nestlensRequestId;

    // An exception that names its own cause says what it replaced; one that
    // does not may still have been mapped from what the handler threw.
    const ownCause = (exception as { cause?: unknown } | null)?.cause;
    const cause = ownCause !== undefined ? ownCause : replaced;
    const described =
      cause === undefined
        ? undefined
        : describeThrown(cause, thrownMaskingFor(this.nestlensConfig));

    const payload: ExceptionEntry['payload'] = {
      name: thrown.name,
      message: thrown.message,
      stack: thrown.stack,
      code: this.getExceptionCode(exception),
      context: 'HTTP',
      // What the client was answered with, or what it would have been: the
      // value's own status, as Nest's default filter answers with it.
      status: answered ?? thrown.status ?? 500,
      ...(described
        ? { cause: { name: described.name, message: described.message, stack: described.stack } }
        : {}),
      // The body by the request watcher's options, which the request's own
      // entry follows: kept out with `captureBody` off, bounded by `maxBodySize`.
      request: {
        method: request?.method,
        url: request?.originalUrl || request?.url,
        body: this.requestBody.on
          ? captureHttpBody(request?.body, this.requestBody.maxBytes)
          : undefined,
      },
      ...notCaptured({
        field: 'request.body',
        option: this.requestBody.option,
        on: this.requestBody.on,
      }),
    };

    // Use collectImmediate for exceptions (important to save immediately)
    this.collector.collectImmediate('exception', payload, requestId);
  }

  /**
   * Records an exception a microservice or gateway handler threw, once per
   * message: `message` is the object its transport created for it.
   */
  recordOutsideHttp(
    exception: unknown,
    origin: ExceptionOrigin,
    message: object | undefined,
    requestId = currentRequestId(),
  ): void {
    if (!this.config.enabled) return;
    if (message) {
      if (recordedMessages.has(message)) return;
      recordedMessages.add(message);
    } else if (origin.type === 'message') {
      leavePending(exception);
    }

    this.record(exception, origin, requestId);
  }

  private record(exception: unknown, origin: ExceptionOrigin, requestId: string | undefined): void {
    const thrown = describeThrown(exception, thrownMaskingFor(this.nestlensConfig));
    if (this.config.ignoreExceptions?.includes(thrown.name)) return;

    const payload: ExceptionEntry['payload'] = {
      name: thrown.name,
      message: thrown.message,
      stack: thrown.stack,
      code: this.getExceptionCode(exception),
      context: origin.type === 'message' ? 'RPC' : 'WebSocket',
      origin,
      ...notCaptured({ field: 'origin.data', ...this.originData[origin.type] }),
    };

    this.collector.collectImmediate('exception', payload, requestId);
  }

  private recordFromRpcHost(exception: unknown, host: ArgumentsHost): void {
    const described = describeMessage(host);
    const message = host.getArgByIndex(1) as unknown;
    const origin: ExceptionOrigin = {
      type: 'message',
      pattern: described.pattern ?? 'unknown',
      transport: described.transport,
      data: this.originData.message.on
        ? capturePayload(host.getArgByIndex(0), ORIGIN_DATA_BYTES)
        : undefined,
    };

    if (typeof message === 'object' && message !== null) {
      this.recordOutsideHttp(exception, origin, message);
      return;
    }

    if (!this.config.enabled || takePending(exception)) return;
    this.record(exception, origin, currentRequestId());
  }

  /**
   * Nest's own filter for a context, from the package that context needs:
   * an `rpc` host exists only where `@nestjs/microservices` is installed, a
   * `ws` one only where `@nestjs/websockets` is.
   */
  private contextFilter(packageName: string, exported: string): ContextFilter {
    const known = this.contextFilters.get(exported);
    if (known) return known;

    const loaded = require(packageName) as Record<string, new () => ContextFilter>;
    const filter = new loaded[exported]();
    this.contextFilters.set(exported, filter);

    return filter;
  }

  private getRequestPath(request: NestLensRequest): string {
    // Express exposes `path`; Fastify only exposes `url` (which includes the query string).
    const expressPath = (request as { path?: string }).path;
    if (typeof expressPath === 'string') {
      return expressPath;
    }
    const url = (request as { url?: string }).url;
    return typeof url === 'string' ? url.split('?')[0] : '';
  }

  /**
   * The application's answer, not ours: the filter Nest would have given the
   * exception to had NestLens not been installed, or Nest's own default.
   *
   * Nest gives an exception to one filter, the first global one whose
   * `@Catch()` matches, last-registered first. An application's catch-all
   * provided as `APP_FILTER` in its root module is registered before
   * NestLens's, so this one was tried first and answered with Nest's default
   * — measured on a deployment as a 500 where the application's filter
   * answers 422. Installing a debugging tool must not change what the
   * application answers.
   *
   * `BaseExceptionFilter` reads its adapter from the `applicationRef` it was
   * constructed with, falling back to its own injected `httpAdapterHost` — and
   * this class supplies that host, so both roads lead to the same adapter.
   */
  private answer(exception: unknown, host: ArgumentsHost): Observable<unknown> | void {
    const next = this.filterAfter(exception);
    if (next) return next.catch(exception, host) as Observable<unknown> | void;

    super.catch(exception, host);
  }

  /**
   * The first global filter Nest tries after this one that takes the
   * exception, by the rule Nest itself applies: no `@Catch()` types, or one
   * the exception is an instance of. Another NestLens's filter is passed over:
   * it would record the exception a second time.
   */
  private filterAfter(exception: unknown): ExceptionFilter | undefined {
    const globals = this.routedFilters ?? this.globalFilters();
    const own = globals.indexOf(this);

    for (let index = own - 1; index >= 0; index -= 1) {
      const filter = globals[index];
      if (filter instanceof ExceptionWatcher) continue;

      const catches =
        (Reflect.getMetadata(FILTER_CATCH_EXCEPTIONS_KEY, filter.constructor) as
          ExceptionType[] | undefined) ?? [];
      if (catches.length === 0 || catches.some((type) => exception instanceof type)) return filter;
    }

    return undefined;
  }

  private getExceptionCode(exception: unknown): string | number | undefined {
    if (exception instanceof HttpException) {
      return exception.getStatus();
    }

    // Check for common error code properties using type guard
    if (this.hasErrorCode(exception)) {
      return exception.code;
    }

    return undefined;
  }

  private hasErrorCode(error: unknown): error is { code: string | number } {
    // `in` throws on anything that is not an object — including `null`, which
    // is what a rejected promise with no reason arrives as. The type said
    // `Error`; the runtime does not.
    if (typeof error !== 'object' || error === null) {
      return false;
    }

    if (!('code' in error)) {
      return false;
    }

    const errorWithCode = error as { code: unknown };
    return typeof errorWithCode.code === 'string' || typeof errorWithCode.code === 'number';
  }
}
