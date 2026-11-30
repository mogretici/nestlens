import {
  CallHandler,
  ExecutionContext,
  HttpException,
  Inject,
  Injectable,
  NestInterceptor,
  Optional,
} from '@nestjs/common';
import { ApplicationConfig, HttpAdapterHost } from '@nestjs/core';
import { isNestLensRequest } from '../api/route-path';
import { ExceptionWatcher } from './exception.watcher';
import type { Request, Response } from 'express';
import { Observable } from 'rxjs';
import { tap } from 'rxjs/operators';
import { v4 as uuidv4 } from 'uuid';
import { CollectorService } from '../core/collector.service';
import { NestLensConfig, NESTLENS_CONFIG, RequestWatcherConfig } from '../nestlens.config';
import { AddressableRequest, resolveClientIp } from '../core/client-ip';
import { currentRequestId } from '../core/request-context';
import { NestLensRequest, RequestEntry, RequestUser } from '../types';
import { resolveWatcherConfig } from './watcher-config';
import { ReportsWatcherStatus, WatcherStatus, switchedOff, watcherDocs } from './watcher-status';
import { describeThrown, thrownMaskingFor } from './thrown-value';
import { assignKey } from '../core/safe-assign';
import { capturePayload } from './capture-payload';
import { CaptureOption, notCaptured } from './not-captured';
import { markStructure } from '../core/payload-structure';
import { NPlusOneDetector, nPlusOneOf } from './query/n-plus-one-detector';
import { REQUEST_ID_HEADER } from './request-id-header';
import { ReplayService } from '../core/replay/replay.service';
import { answeredStatus } from './answered-status';

/**
 * What a failed request records as its response. `name` is the exception's
 * type, as an exception entry's `name` is; `error` is its message, the
 * application's text, matched as data.
 */
const FAILED_RESPONSE = { error: 'content', name: 'owned' } as const;

export { REQUEST_ID_HEADER };

/**
 * Whether a handler's throw is a failure: anything but an `HttpException` below
 * 500. Recognised by its methods as well as its class, as a host may load a
 * second copy of `@nestjs/common` whose class is not this one.
 */
const isFailure = (thrown: unknown): boolean => {
  const exception = thrown as Partial<Pick<HttpException, 'getStatus' | 'getResponse'>> | null;
  const isHttpException =
    thrown instanceof HttpException ||
    (typeof exception?.getStatus === 'function' && typeof exception.getResponse === 'function');
  if (!isHttpException) return true;

  const status = (exception as Pick<HttpException, 'getStatus'>).getStatus();
  return typeof status !== 'number' || status >= 500;
};

@Injectable()
export class RequestWatcher implements NestInterceptor, ReportsWatcherStatus {
  private readonly config: RequestWatcherConfig;
  /** What the capture options keep out, for an answered request and a failed one. Fixed at startup. */
  private readonly keptOut: Record<
    'answered' | 'failed',
    Pick<RequestEntry['payload'], 'notCaptured'>
  >;

  constructor(
    private readonly collector: CollectorService,
    @Inject(NESTLENS_CONFIG)
    private readonly nestlensConfig: NestLensConfig,
    private readonly httpAdapterHost: HttpAdapterHost,
    private readonly applicationConfig: ApplicationConfig,
    @Optional() private readonly nPlusOne?: NPlusOneDetector,
    @Optional() private readonly replays?: ReplayService,
    @Optional() private readonly exceptions?: ExceptionWatcher,
  ) {
    const watcherConfig = nestlensConfig.watchers?.request;
    this.config = resolveWatcherConfig(watcherConfig);
    this.keptOut = { answered: this.notCaptured(true), failed: this.notCaptured(false) };
  }

  watcherStatus(): WatcherStatus {
    if (!this.config.enabled) return switchedOff(watcherDocs('watchers/request'));

    return {
      state: 'recording',
      reason: 'Installed as a global interceptor on every HTTP route.',
      docs: watcherDocs('watchers/request'),
    };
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

  intercept(context: ExecutionContext, next: CallHandler): Observable<unknown> {
    if (!this.config.enabled) {
      return next.handle();
    }

    // Only handle HTTP context (skip GraphQL, WebSocket, etc.)
    const contextType = context.getType<string>();
    if (contextType !== 'http') {
      return next.handle();
    }

    const ctx = context.switchToHttp();
    const request = ctx.getRequest<NestLensRequest>();
    const response = ctx.getResponse<Response>();

    // Guard against undefined request or missing path (e.g., in non-HTTP contexts)
    if (!request) {
      return next.handle();
    }
    const requestPath = this.getRequestPath(request);
    if (!requestPath) {
      return next.handle();
    }

    // Skip NestLens's own traffic — dashboard, API and event stream. The global
    // prefix has to be taken into account, otherwise NestLens records its own
    // dashboard polling and buries the entries the user actually came for.
    if (
      isNestLensRequest(
        requestPath,
        this.nestlensConfig.path,
        this.applicationConfig.getGlobalPrefix(),
      )
    ) {
      return next.handle();
    }

    // Skip ignored paths
    if (this.config.ignorePaths?.some((p) => requestPath.startsWith(p))) {
      return next.handle();
    }

    // The context middleware has already opened one for this request; falling
    // back keeps the watcher usable where the middleware did not run.
    const requestId = request.nestlensRequestId ?? currentRequestId() ?? uuidv4();
    const startTime = Date.now();
    // Only when asked for. `process.memoryUsage()` walks V8's heap statistics,
    // and two of those per request came to about 2.5% of the process's CPU
    // under load — for a figure that is `heapUsed` minus `heapUsed`, a global
    // counter read either side of a handler that shares the heap with every
    // other request in flight. Measured on an endpoint returning `{ok:true}`,
    // it ranged from -570KB to +671KB and came out negative once in thirty.
    // See `captureMemory`.
    const startMemory = this.config.captureMemory ? process.memoryUsage().heapUsed : undefined;

    // Attach request ID to request object for correlation
    request.nestlensRequestId = requestId;
    // Adapter-agnostic header write (Express: setHeader, Fastify: header)
    this.httpAdapterHost.httpAdapter.setHeader(response, REQUEST_ID_HEADER, requestId);

    // The Host it was sent to, kept apart from the headers: the hostname
    // filter and replay read it, whatever `captureHeaders` says.
    const host = request.headers.host;
    const hostname = typeof host === 'string' && host.length > 0 ? { hostname: host } : {};

    // Capture headers (filtered)
    const headers =
      this.config.captureHeaders !== false ? this.captureHeaders(request.headers) : undefined;

    // Capture body
    const body = this.config.captureBody !== false ? this.captureBody(request.body) : undefined;

    // Capture controller/handler info (Telescope-like)
    const controllerInfo = this.captureControllerInfo(context);

    // Capture user info (Telescope-like)
    const user = this.captureUser(request);

    // Capture session (Telescope-like)
    const session = this.captureSession(request);

    // Get custom tags
    const tagsPromise = this.captureTags(request);

    // Detect if this is a GraphQL request (robust detection)
    const isGraphQL = this.isGraphQLRequest(request);

    const replayOf = this.replayOf(request);

    return next.handle().pipe(
      tap({
        next: async (responseBody) => {
          // Read before anything is awaited: once the response is done, the
          // context middleware lets the request's N+1 count go.
          const nPlusOne = this.nPlusOneOf(requestId);
          const duration = Date.now() - startTime;
          const memory =
            startMemory === undefined ? undefined : process.memoryUsage().heapUsed - startMemory;

          // Capture response headers (Telescope-like)
          const responseHeaders = this.captureResponseHeaders(response);

          // Await tags
          const tags = await tagsPromise;

          const payload: RequestEntry['payload'] = {
            method: request.method,
            url: request.originalUrl || request.url,
            path: requestPath,
            query: request.query as Record<string, unknown>,
            params: request.params as Record<string, unknown>,
            headers,
            ...hostname,
            body,
            ip: this.getClientIp(request),
            userAgent: request.headers['user-agent'],
            statusCode: response.statusCode,
            responseBody:
              this.config.captureResponse !== false ? this.captureBody(responseBody) : undefined,
            responseHeaders,
            duration,
            memory,
            // Telescope-like fields
            controllerAction: controllerInfo.controllerAction,
            handler: controllerInfo.handler,
            user,
            session,
            tags,
            // GraphQL detection flag
            isGraphQL,
            ...nPlusOne,
            ...replayOf,
            ...this.keptOutOf('answered'),
          };

          this.collector.collect('request', payload, requestId);
        },
        error: async (thrown) => {
          // Before any filter runs: the application's own may be tried ahead
          // of NestLens's and take the exception, which then reaches no other.
          this.exceptions?.noteHttp(thrown, request);

          const nPlusOne = this.nPlusOneOf(requestId);
          // Anything can be thrown, including `null`. Reading `.status` off it
          // here used to take the process down from inside an RxJS error
          // handler, where nothing was left to catch it. See `describeThrown`.
          const error = describeThrown(thrown, thrownMaskingFor(this.nestlensConfig));

          const duration = Date.now() - startTime;
          const memory =
            startMemory === undefined ? undefined : process.memoryUsage().heapUsed - startMemory;

          // The status the application answered with, once its exception
          // filter has: the error path runs before any filter, and the
          // thrown value's status is not always the answer — a catch-all
          // filter of the application's can turn any exception into a 422.
          const answer = answeredStatus(response, error.status ?? 500);
          let completed!: () => void;
          this.collector.holdForShutdown(
            new Promise<void>((resolve) => (completed = resolve)),
            answer.now,
          );
          try {
            const statusCode = await answer.status;
            // The answer is out, so a filter of NestLens's has run if it was
            // going to: the exception it was handed, or the one noted when
            // none was, is recorded with the status that went out.
            this.exceptions?.settleHttp(request, statusCode);

            // Capture response headers (Telescope-like)
            const responseHeaders = this.captureResponseHeaders(response);

            // Await tags
            const tags = await tagsPromise;

            const payload: RequestEntry['payload'] = {
              method: request.method,
              url: request.originalUrl || request.url,
              path: requestPath,
              query: request.query as Record<string, unknown>,
              params: request.params as Record<string, unknown>,
              headers,
              ...hostname,
              body,
              ip: this.getClientIp(request),
              userAgent: request.headers['user-agent'],
              statusCode,
              // The handler threw something it did not mean as an answer: not
              // an HttpException below 500. A failure however the response
              // reads, which is what `failures-only` keeps. An error merely
              // carrying a 4xx `status` — an AxiosError for the upstream's
              // 404 — is not the handler's answer, and counts.
              ...(isFailure(thrown) ? { failed: true } : {}),
              responseBody: markStructure(
                { error: error.message, name: error.name },
                FAILED_RESPONSE,
              ),
              responseHeaders,
              duration,
              memory,
              // Telescope-like fields
              controllerAction: controllerInfo.controllerAction,
              handler: controllerInfo.handler,
              user,
              session,
              tags,
              // GraphQL detection flag
              isGraphQL,
              ...nPlusOne,
              ...replayOf,
              // The response recorded is the error, whatever `captureResponse` says.
              ...this.keptOutOf('failed'),
            };

            // Awaited inside the hold: `collect` buffers the entry only after
            // an async `filter` has answered, and the final flush must not
            // run before it has.
            await this.collector.collect('request', payload, requestId);
          } finally {
            completed();
          }
        },
      }),
    );
  }

  /**
   * The entry this request replays, when NestLens's replay opened its connection.
   *
   * Read from the connection, never from a header: only a connection the replay
   * service opened in process is in its map, so no client can mark a request
   * of its own as a replay. Fastify's request carries the socket as Express's
   * does.
   */
  private replayOf(request: NestLensRequest): Pick<RequestEntry['payload'], 'replayOf'> {
    const socket = (request as { socket?: unknown }).socket;
    const origin = this.replays?.originOf(socket);
    return origin === undefined ? {} : { replayOf: origin };
  }

  /**
   * A copy of what the options keep out, for one entry. The list is decided
   * once; each entry gets its own, so nothing that changes one entry — a
   * filter, a storage of the application's, a collector with masking off —
   * reaches another.
   */
  private keptOutOf(path: 'answered' | 'failed'): Pick<RequestEntry['payload'], 'notCaptured'> {
    const list = this.keptOut[path].notCaptured;
    return list ? { notCaptured: list.map((item) => ({ ...item })) } : {};
  }

  /** What the capture options keep out of this watcher's entries. */
  private notCaptured(answered: boolean): Pick<RequestEntry['payload'], 'notCaptured'> {
    const option = (
      name: Extract<keyof RequestWatcherConfig, `capture${string}`>,
    ): CaptureOption => ({
      option: `watchers.request.${name}`,
      on: this.config[name] !== false,
    });

    return notCaptured(
      { field: 'headers', ...option('captureHeaders') },
      { field: 'body', ...option('captureBody') },
      { field: 'responseBody', ...option('captureResponse'), applies: answered },
      { field: 'responseHeaders', ...option('captureResponseHeaders') },
      { field: 'user', ...option('captureUser') },
      { field: 'session', ...option('captureSession') },
    );
  }

  /** The statements the query watcher found this request repeating, when there are any. */
  private nPlusOneOf(requestId: string): Pick<RequestEntry['payload'], 'nPlusOne'> {
    return nPlusOneOf(this.nPlusOne, requestId);
  }

  /**
   * The request's headers, flattened to strings.
   *
   * Masked by the collector, as every entry's headers are, by
   * `security.dataMasking.sensitiveHeaders` and its defaults. This used to
   * mask a fixed list of its own, so a header term a reader configured never
   * reached a request.
   */
  private captureHeaders(headers: Request['headers']): Record<string, string> {
    const result: Record<string, string> = {};

    for (const [key, value] of Object.entries(headers)) {
      if (typeof value === 'string') {
        result[key] = value;
      } else if (Array.isArray(value)) {
        result[key] = value.join(', ');
      }
    }

    return result;
  }

  private captureBody(body: unknown): unknown {
    // 64KB default; 0 captures nothing.
    return body ? capturePayload(body, this.config.maxBodySize ?? 64 * 1024) : undefined;
  }

  /**
   * The client's address, by the same rule the guard authorizes with.
   *
   * This used to read `X-Forwarded-For` whatever the configuration said, while
   * the guard read it only under `trustProxy` — so with the defaults the
   * dashboard displayed an address the caller had chosen and the whitelist
   * checked a different one.
   */
  private getClientIp(request: Request): string | undefined {
    return resolveClientIp(
      request as unknown as AddressableRequest,
      this.nestlensConfig.trustProxy,
    );
  }

  private captureControllerInfo(context: ExecutionContext): {
    controllerAction?: string;
    handler?: string;
  } {
    if (this.config.captureControllerInfo === false) {
      return {};
    }

    try {
      const controller = context.getClass();
      const handler = context.getHandler();
      const controllerName = controller?.name;
      const handlerName = handler?.name;

      return {
        controllerAction:
          controllerName && handlerName ? `${controllerName}.${handlerName}` : undefined,
        handler: handlerName,
      };
    } catch {
      return {};
    }
  }

  private captureUser(request: NestLensRequest): RequestUser | undefined {
    if (this.config.captureUser === false) {
      return undefined;
    }

    try {
      const user = (request as Request & { user?: Record<string, unknown> }).user;
      if (!user) return undefined;

      // Extract common user fields
      return {
        id: (user.id ?? user._id ?? user.userId) as string | number,
        name: (user.name ?? user.username ?? user.displayName) as string | undefined,
        email: (user.email ?? user.emailAddress) as string | undefined,
      };
    } catch {
      return undefined;
    }
  }

  private captureSession(request: NestLensRequest): Record<string, unknown> | undefined {
    if (this.config.captureSession === false) {
      return undefined;
    }

    try {
      const session = (request as Request & { session?: Record<string, unknown> }).session;
      if (!session) return undefined;

      // Filter out internal session properties.
      //
      // Written through `assignKey` because a session is deserialised from a
      // store, and what it holds came from the application's users — so
      // `__proto__` is a name it can carry, unlike a header, which Node drops
      // before a handler ever sees it.
      const filtered: Record<string, unknown> = {};
      for (const [key, value] of Object.entries(session)) {
        if (!key.startsWith('_') && key !== 'cookie') {
          assignKey(filtered, key, value);
        }
      }

      return Object.keys(filtered).length > 0 ? filtered : undefined;
    } catch {
      return undefined;
    }
  }

  private captureResponseHeaders(response: Response): Record<string, string> | undefined {
    if (this.config.captureResponseHeaders === false) {
      return undefined;
    }

    try {
      const headers: Record<string, string> = {};
      const rawHeaders = response.getHeaders();

      for (const [key, value] of Object.entries(rawHeaders)) {
        if (typeof value === 'string') {
          headers[key] = value;
        } else if (typeof value === 'number') {
          headers[key] = String(value);
        } else if (Array.isArray(value)) {
          headers[key] = value.join(', ');
        }
      }

      return Object.keys(headers).length > 0 ? headers : undefined;
    } catch {
      return undefined;
    }
  }

  private async captureTags(request: NestLensRequest): Promise<string[] | undefined> {
    if (!this.config.tags) {
      return undefined;
    }

    try {
      const tags = await this.config.tags(request);
      return tags && tags.length > 0 ? tags : undefined;
    } catch {
      return undefined;
    }
  }

  /**
   * Detect if a request is a GraphQL request using content-based detection.
   *
   * Best Practice: Detect based on request body structure, not URL path.
   * This works regardless of which endpoint serves GraphQL (/graphql, /api/gql, etc.)
   *
   * GraphQL request characteristics:
   * 1. POST method (standard for mutations, common for queries)
   * 2. JSON or GraphQL content-type
   * 3. Body contains 'query' field with valid GraphQL syntax
   * 4. Optionally: 'variables' (object) and 'operationName' (string)
   */
  private isGraphQLRequest(request: Request): boolean {
    // GraphQL requests are typically POST
    if (request.method !== 'POST') {
      return false;
    }

    // Check Content-Type
    const contentType = request.headers['content-type']?.toLowerCase() || '';
    if (!contentType.includes('application/json') && !contentType.includes('application/graphql')) {
      return false;
    }

    // Body must be an object
    const body = request.body;
    if (!body || typeof body !== 'object') {
      return false;
    }

    const bodyObj = body as Record<string, unknown>;

    // GraphQL requests MUST have a 'query' field that is a string
    if (!('query' in bodyObj) || typeof bodyObj.query !== 'string') {
      return false;
    }

    const query = bodyObj.query.trim();
    if (!query) {
      return false;
    }

    // Validate GraphQL syntax: must start with query/mutation/subscription or anonymous query {
    const graphqlPattern = /^(query|mutation|subscription)\b|^\s*\{/i;

    return graphqlPattern.test(query);
  }
}
