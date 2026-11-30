import { Inject, Injectable, OnModuleInit, Optional, OnModuleDestroy } from '@nestjs/common';
import { ModuleRef } from '@nestjs/core';
import { CollectorService } from '../core/collector.service';
import { attachHosts } from './host-token';
import { createTermMatcher } from '../core/term-matcher';
import { maskReplacementOf } from '../core/mask-replacement';
import { markStructure, OMITTED_VALUE, structureOf } from '../core/payload-structure';
import {
  HttpClientWatcherConfig,
  NestLensConfig,
  NESTLENS_API_PREFIX,
  NESTLENS_CONFIG,
} from '../nestlens.config';
import { HttpClientEntry } from '../types';
import { resolveWatcherConfig } from './watcher-config';
import { capturePayload } from './capture-payload';
import { notCaptured } from './not-captured';
import { ReportsWatcherStatus, WatcherStatus, hostWatcherStatus } from './watcher-status';
import { decodeBody, readTextBody } from './http-client-body';
import { ChannelCall, RedirectListener, subscribeToOutgoingCalls } from './http-client-channels';
import { InternalLogger } from '../core/internal-logger';
import { TracingSuppressedReader, resolveTracingSuppressed } from '../core/trace-context';

/**
 * The axios surface this watcher touches.
 *
 * axios is an optional peer, so its types cannot be imported — these describe
 * the runtime shape instead. Anything accepting an instance takes `unknown`
 * and narrows here, so callers can pass a real `AxiosInstance` or an
 * `HttpService` without a type conflict.
 */
interface RequestConfigLike {
  metadata?: { nestlensStartTime?: number };
  method?: string;
  url?: string;
  baseURL?: string;
  headers?: Record<string, unknown>;
  data?: unknown;
  transformRequest?: unknown;
}

interface ResponseLike {
  config: RequestConfigLike;
  status?: number;
  headers?: Record<string, unknown>;
  data?: unknown;
}

interface RequestErrorLike {
  config?: RequestConfigLike;
  message?: string;
  response?: { status?: number; headers?: Record<string, unknown>; data?: unknown };
}

interface InterceptorManager<T> {
  use(onFulfilled: (value: T) => T, onRejected: (error: unknown) => unknown): unknown;
  /** axios returns an id from `use` and removes it here. */
  eject?(id: unknown): void;
}

interface AxiosLike {
  interceptors: {
    request: InterceptorManager<RequestConfigLike>;
    response: InterceptorManager<ResponseLike>;
  };
  /** The URL a config resolves to, `baseURL` and `params` included. */
  getUri?(config: RequestConfigLike): string;
}

/**
 * An axios call in flight, which the diagnostics channels are to leave to the
 * interceptors.
 *
 * axios on Node sends through `node:http` (or undici, with its `fetch`
 * adapter), so a handed-over instance's call is seen twice: by its interceptors
 * and by the channels. The interceptors' entry is the one kept — it has the
 * bodies, which `node:http`'s channels do not carry, and it is what a reader
 * who handed an instance over has always seen. The claim is made from a
 * `transformRequest` step, which axios runs after every request interceptor,
 * so the URL is final; the first channel call with the same method and URL
 * takes it, and the interceptors give back one nothing took.
 */
interface Claim {
  /** Absent for a redirect's next hop, which may change the method. */
  method?: string;
  url: string;
  /** The hops a claimed call was redirected to, given back with it. */
  hops: Claim[];
}

/** Claims left untaken past this are the oldest, from calls that never sent. */
const MAX_CLAIMS = 1000;

const comparableUrl = (url: string): string => {
  try {
    const parsed = new URL(url);
    return `${parsed.origin}${parsed.pathname}${parsed.search}`;
  } catch {
    return url;
  }
};

/** A call to a NestLens API — this one's or another application's, as the MCP server makes. */
const isNestLensApi = (url: string): boolean => {
  try {
    return new URL(url).pathname.split('/').includes(NESTLENS_API_PREFIX);
  } catch {
    return false;
  }
};

const hostnameOf = (url: string): string | undefined => {
  try {
    return new URL(url).hostname;
  } catch {
    return undefined;
  }
};

/** A URL's path, without its query string or fragment, relative or not. */
const pathnameOf = (url: string): string => {
  try {
    return new URL(url).pathname;
  } catch {
    const path = url.split(/[?#]/, 1)[0];
    return path.startsWith('/') ? path : `/${path}`;
  }
};

/**
 * The URL an axios call goes to: its `baseURL` and `params` included, as axios
 * itself resolves them. An instance made with a `baseURL` is called with a
 * path alone — `instance.get('health')` — and its config's `url` is just that,
 * so `ignoreHosts` saw no host and `ignorePaths` no leading slash, and the
 * entry recorded no host either.
 */
const resolvedUrlOf = (config: RequestConfigLike, instance?: AxiosLike): string => {
  const url = config.url ?? '';
  try {
    const resolved = instance?.getUri?.(config);
    if (resolved) return resolved;
  } catch {
    // Joined by hand below, as axios joins them.
  }
  if (!config.baseURL || /^[a-z][a-z\d+.-]*:\/\//i.test(url)) return url;

  return `${config.baseURL.replace(/\/+$/, '')}/${url.replace(/^\/+/, '')}`;
};

const contentTypeOf = (headers: Record<string, unknown> | undefined): string | undefined => {
  for (const [name, value] of Object.entries(headers ?? {})) {
    if (name.toLowerCase() === 'content-type' && typeof value === 'string') return value;
  }
  return undefined;
};

/** What one entry is built from, whichever path saw the call. */
interface OutgoingCall {
  method: string;
  url: string;
  requestHeaders?: Record<string, unknown>;
  requestBody?: unknown;
  statusCode?: number;
  responseHeaders?: Record<string, unknown>;
  responseBody?: unknown;
  duration: number;
  error?: string;
  requestId?: string;
}

/** An interceptor this watcher installed, and where to take it off. */
interface InstalledInterceptor {
  instance: AxiosLike;
  kind: 'request' | 'response';
  id: unknown;
}

/**
 * An axios instance is callable, so `typeof` reports `'function'`.
 *
 * This checked for `'object'` alone, which no axios instance has ever
 * satisfied: `axios.create()` returns a wrapped function with the interceptor
 * managers hung off it, and `HttpService.axiosRef` hands back that same
 * function. So every client this watcher was ever given — the documented
 * `NESTLENS_HTTP_CLIENT` token included — was answered with
 * `Invalid axios instance provided` and nothing was recorded. Measured against
 * `@nestjs/axios` 4: `typeof axiosRef` is `'function'`.
 *
 * The rest of the check is what actually identifies one, and it is unchanged.
 */
function hasInterceptors(value: unknown): value is AxiosLike {
  if (!value || (typeof value !== 'object' && typeof value !== 'function')) return false;
  const { interceptors } = value as { interceptors?: unknown };
  if (!interceptors || typeof interceptors !== 'object') return false;

  const { request, response } = interceptors as { request?: unknown; response?: unknown };

  return (
    typeof (request as InterceptorManager<unknown> | undefined)?.use === 'function' &&
    typeof (response as InterceptorManager<unknown> | undefined)?.use === 'function'
  );
}

// Token for injecting custom axios instance
export const NESTLENS_HTTP_CLIENT = Symbol('NESTLENS_HTTP_CLIENT');

@Injectable()
export class HttpClientWatcher implements OnModuleInit, OnModuleDestroy, ReportsWatcherStatus {
  private readonly logger = new InternalLogger(HttpClientWatcher.name);
  private readonly config: HttpClientWatcherConfig;
  /** What a value this watcher masks is recorded as, as the collector records one. */
  private readonly maskReplacement: string;
  /** A watcher for each further host provided under the same token. */
  private siblings: HttpClientWatcher[] = [];
  /** Gives back the hosts this watcher took; nothing, if it took none. */
  private releaseHosts: () => void = () => undefined;
  private readonly maxBodySize: number;
  /** Every interceptor installed, so `onModuleDestroy` can eject them. */
  private readonly installed: InstalledInterceptor[] = [];
  private matchesRequestParam?: (fieldName: string) => boolean;
  private matchesResponseParam?: (fieldName: string) => boolean;
  private matchesHeader?: (fieldName: string) => boolean;
  /** Unsubscribes from the diagnostics channels; set while subscribed. */
  private stopChannels?: () => void;
  /** A sibling records its host through interceptors; the channels are the first watcher's. */
  private ownsChannels = true;
  /** Shared with the siblings, whose interceptors claim calls from the same channels. */
  private claims: Claim[] = [];
  private readonly claimByConfig = new WeakMap<object, Claim>();
  private faultReported = false;
  /** Set when OpenTelemetry is there to say a call is its exporter's own. */
  private readonly tracingSuppressed?: TracingSuppressedReader;

  constructor(
    private readonly collector: CollectorService,
    @Inject(NESTLENS_CONFIG)
    private readonly nestlensConfig: NestLensConfig,
    @Optional()
    @Inject(NESTLENS_HTTP_CLIENT)
    private axiosInstance?: unknown,
    @Optional()
    private readonly moduleRef?: ModuleRef,
  ) {
    const watcherConfig = nestlensConfig.watchers?.httpClient;
    this.config = resolveWatcherConfig(watcherConfig);
    this.maskReplacement = maskReplacementOf(nestlensConfig.security?.dataMasking?.maskReplacement);
    this.maxBodySize = this.config.maxBodySize ?? 64 * 1024; // 64KB default; 0 captures nothing
    this.tracingSuppressed = this.config.enabled
      ? resolveTracingSuppressed(nestlensConfig.openTelemetry)
      : undefined;
  }

  onModuleInit() {
    if (!this.config.enabled) {
      return;
    }

    if (this.ownsChannels && this.usesChannels() && !this.stopChannels) {
      this.stopChannels = subscribeToOutgoingCalls(this.channelSink(), (error) =>
        this.reportFault(error),
      );
    }

    const attached = attachHosts({
      injected: this.axiosInstance,
      moduleRef: this.moduleRef,
      token: NESTLENS_HTTP_CLIENT,
      logger: this.logger,
      watcher: 'HttpClientWatcher',
      sibling: (host) => {
        const sibling = new HttpClientWatcher(this.collector, this.nestlensConfig, host as never);
        sibling.ownsChannels = false;
        sibling.claims = this.claims;
        return sibling;
      },
      // Installed on `axiosRef` when there is one, so that is what is claimed.
      identify: (host) => (host as { axiosRef?: unknown } | undefined)?.axiosRef ?? host,
    });
    this.axiosInstance = attached.host as typeof this.axiosInstance;
    this.siblings = attached.siblings;
    this.releaseHosts = attached.release;

    if (!this.axiosInstance) {
      if (!this.stopChannels) {
        this.logger.debug(
          'HttpClientWatcher: diagnosticsChannels is off and no axios instance was provided. ' +
            'Provide your axios/HttpService instance with the NESTLENS_HTTP_CLIENT token.',
        );
      }
      return;
    }

    this.setupInterceptors(this.axiosInstance);
  }

  watcherStatus(): WatcherStatus {
    const channels = this.stopChannels !== undefined;
    const interceptors = this.isIntercepting();

    return hostWatcherStatus({
      enabled: this.config.enabled === true,
      page: 'watchers/http-client',
      section: 'provide-an-http-client-to-nestlens',
      recording:
        channels && interceptors
          ? "Recording outgoing fetch and node:http(s) calls through Node's diagnostics channels, and the axios instance it was handed through its interceptors."
          : channels
            ? "Recording outgoing fetch and node:http(s) calls through Node's diagnostics channels."
            : interceptors
              ? 'Recording the outgoing requests of the axios instance it was handed.'
              : undefined,
      unusable: this.axiosInstance
        ? 'diagnosticsChannels is false, and the object provided under NESTLENS_HTTP_CLIENT is neither an axios instance nor an HttpService.'
        : undefined,
      missing:
        'diagnosticsChannels is false, no axios instance or HttpService is provided under NESTLENS_HTTP_CLIENT, and setupInterceptors() has not been called.',
    });
  }

  private isIntercepting(): boolean {
    return this.installed.length > 0 || this.siblings.some((sibling) => sibling.isIntercepting());
  }

  private usesChannels(): boolean {
    return this.config.diagnosticsChannels !== false;
  }

  private channelSink(): Parameters<typeof subscribeToOutgoingCalls>[0] {
    return {
      accepts: (method, url) => this.acceptsChannelCall(method, url),
      requestBodyLimit: this.config.captureRequestBody !== false ? this.maxBodySize : undefined,
      responseBodyLimit: this.config.captureResponseBody !== false ? this.maxBodySize : undefined,
      record: (call) => this.recordChannelCall(call),
    };
  }

  private acceptsChannelCall(method: string, url: string): boolean | RedirectListener {
    if (isNestLensApi(url) || this.isIgnored(url)) return false;
    // An OpenTelemetry exporter sending its batch: telemetry, not the application's call.
    if (this.tracingSuppressed?.()) return false;

    const comparable = comparableUrl(url);
    const index = this.claims.findIndex(
      (claim) => (claim.method ?? method) === method && claim.url === comparable,
    );
    if (index < 0) return true;

    const [claim] = this.claims.splice(index, 1);
    // axios follows a redirect itself, and its entry is the whole call.
    return (location) => this.claimHop(claim, location);
  }

  private claimHop(claim: Claim, location: string): void {
    const hop: Claim = { url: comparableUrl(location), hops: [] };
    claim.hops.push(hop);
    this.addClaim(hop);
  }

  private addClaim(claim: Claim): void {
    this.claims.push(claim);
    if (this.claims.length > MAX_CLAIMS) this.claims.shift();
  }

  private recordChannelCall(call: ChannelCall): void {
    this.record({
      method: call.method,
      url: call.url,
      requestHeaders: call.requestHeaders,
      requestBody:
        call.requestBody && decodeBody(call.requestBody, call.requestHeaders, this.maxBodySize),
      statusCode: call.statusCode,
      responseHeaders: call.responseHeaders,
      responseBody:
        call.responseBody && decodeBody(call.responseBody, call.responseHeaders, this.maxBodySize),
      duration: call.duration,
      error: call.error,
      requestId: call.requestId,
    });
  }

  /** Once per watcher: a fault repeats on every call, and the log is the application's. */
  private reportFault(error: unknown): void {
    if (this.faultReported) return;
    this.faultReported = true;
    this.logger.warn(
      `An outgoing call could not be recorded: ${error instanceof Error ? error.message : String(error)}`,
    );
  }

  /** Marks this axios call as the interceptors' own, for the channels to leave alone. */
  private claim(instance: AxiosLike, config: RequestConfigLike): void {
    let url = config.url ?? '';
    try {
      url = instance.getUri?.(config) ?? url;
    } catch {
      // The URL as written, then: a claim that matches nothing costs a duplicate, never an entry.
    }

    const claim: Claim = {
      method: (config.method ?? 'GET').toUpperCase(),
      url: comparableUrl(url),
      hops: [],
    };
    this.addClaim(claim);
    this.claimByConfig.set(config, claim);
  }

  private releaseClaim(config: RequestConfigLike | undefined): void {
    const claim = config && this.claimByConfig.get(config);
    if (!claim) return;

    this.claimByConfig.delete(config);
    const release = (each: Claim): void => {
      const index = this.claims.indexOf(each);
      if (index >= 0) this.claims.splice(index, 1);
      each.hops.forEach(release);
    };
    release(claim);
  }

  /** Whether `ignoreHosts` or `ignorePaths` leaves this call out. */
  private isIgnored(url: string): boolean {
    const hostname = hostnameOf(url);
    if (hostname !== undefined && this.config.ignoreHosts?.some((h) => hostname.includes(h))) {
      return true;
    }

    const ignoredPaths = this.config.ignorePaths;
    if (!ignoredPaths?.length) return false;

    const path = pathnameOf(url);
    return ignoredPaths.some((prefix) => path.startsWith(prefix));
  }

  /**
   * Setup interceptors on an axios instance.
   * Can be called manually if you want to track a specific axios instance.
   */
  setupInterceptors(axiosInstance: unknown): void {
    // Off means off for the manual API too: it is injectable either way.
    if (!this.config.enabled) return;

    // @nestjs/axios wraps the real instance behind `axiosRef`.
    const candidate =
      (axiosInstance as { axiosRef?: unknown } | undefined)?.axiosRef ?? axiosInstance;

    if (!hasInterceptors(candidate)) {
      this.logger.warn('Invalid axios instance provided');
      return;
    }

    // Read off the config axios dispatches, after every request interceptor.
    const claim = (config: RequestConfigLike): void => this.claim(candidate, config);
    function claimForInterceptors(this: RequestConfigLike, data: unknown): unknown {
      claim(this);
      return data;
    }

    // Request interceptor - capture start time
    this.installed.push({
      instance: candidate,
      kind: 'request',
      id: candidate.interceptors.request.use(
        (config) => {
          config.metadata = {
            ...config.metadata,
            nestlensStartTime: Date.now(),
          };
          if (this.usesChannels()) {
            const steps = config.transformRequest;
            config.transformRequest = [
              ...(Array.isArray(steps) ? steps : steps ? [steps] : []),
              claimForInterceptors,
            ];
          }
          return config;
        },
        (error: unknown) => Promise.reject(error),
      ),
    });

    // Response interceptor - capture response and log
    this.installed.push({
      instance: candidate,
      kind: 'response',
      id: candidate.interceptors.response.use(
        (response) => {
          this.releaseClaim(response.config);
          this.collectEntry(
            response.config,
            response.status,
            response.headers,
            response.data,
            undefined,
            candidate,
          );
          return response;
        },
        (error: unknown) => {
          const { config, response, message } = (error ?? {}) as RequestErrorLike;

          this.releaseClaim(config);
          this.collectEntry(
            config,
            response?.status,
            response?.headers,
            response?.data,
            message,
            candidate,
          );

          return Promise.reject(error);
        },
      ),
    });

    this.logger.log('HTTP Client interceptors installed');
  }

  /**
   * Takes the interceptors back off.
   *
   * They live on an axios instance the application owns and keeps, so closing
   * the module has to remove them. Otherwise the host goes on recording
   * through a watcher whose collector is gone — and a process that builds the
   * module more than once against the same instance, as tests and
   * `nest start --hmr` do, installs another pair each round: measured at three
   * lifecycles, three request interceptors and three response interceptors on
   * one instance.
   */
  onModuleDestroy(): void {
    this.stopChannels?.();
    this.stopChannels = undefined;

    for (const sibling of this.siblings) sibling.onModuleDestroy();
    this.siblings = [];
    this.releaseHosts();
    this.releaseHosts = () => undefined;

    for (const { instance, kind, id } of this.installed) {
      instance.interceptors[kind].eject?.(id);
    }

    this.installed.length = 0;
  }

  private collectEntry(
    config: RequestConfigLike | undefined,
    statusCode?: number,
    responseHeaders?: Record<string, unknown>,
    responseData?: unknown,
    errorMessage?: string,
    instance?: AxiosLike,
  ): void {
    if (!config) return;

    const startTime = config.metadata?.nestlensStartTime ?? Date.now();

    this.record({
      method: config.method || 'GET',
      url: resolvedUrlOf(config, instance),
      requestHeaders: config.headers,
      requestBody:
        typeof config.data === 'string'
          ? readTextBody(config.data, contentTypeOf(config.headers))
          : config.data,
      statusCode,
      responseHeaders,
      responseBody:
        typeof responseData === 'string'
          ? readTextBody(responseData, contentTypeOf(responseHeaders))
          : responseData,
      duration: Date.now() - startTime,
      error: errorMessage,
    });
  }

  private record(call: OutgoingCall): void {
    let hostname: string | undefined;
    let path: string | undefined;

    try {
      const url = new URL(call.url);
      hostname = url.hostname;
      path = url.pathname + url.search;
    } catch {
      // Relative URL or invalid
      path = call.url;
    }

    if (this.isIgnored(call.url)) {
      return;
    }

    // Built once per watcher rather than per request: the lists do not change
    // after construction and the matcher remembers the answers it has given.
    const matchesRequestParam = (this.matchesRequestParam ??= createTermMatcher([
      ...HttpClientWatcher.DEFAULT_SENSITIVE_REQUEST_PARAMS,
      ...(this.config.sensitiveRequestParams ?? []),
    ]));
    const matchesResponseParam = (this.matchesResponseParam ??= createTermMatcher([
      ...HttpClientWatcher.DEFAULT_SENSITIVE_RESPONSE_PARAMS,
      ...(this.config.sensitiveResponseParams ?? []),
    ]));

    const payload: HttpClientEntry['payload'] = {
      method: call.method.toUpperCase(),
      url: call.url,
      hostname,
      path,
      requestHeaders: this.captureHeaders(call.requestHeaders),
      requestBody:
        this.config.captureRequestBody !== false
          ? this.captureBody(call.requestBody, matchesRequestParam)
          : undefined,
      statusCode: call.statusCode,
      responseHeaders: this.captureHeaders(call.responseHeaders),
      responseBody:
        this.config.captureResponseBody !== false
          ? this.captureBody(call.responseBody, matchesResponseParam)
          : undefined,
      duration: call.duration,
      error: call.error,
      ...notCaptured(
        {
          field: 'requestBody',
          option: 'watchers.httpClient.captureRequestBody',
          on: this.config.captureRequestBody !== false,
        },
        {
          field: 'responseBody',
          option: 'watchers.httpClient.captureResponseBody',
          on: this.config.captureResponseBody !== false,
          // A call that failed before an answer arrived has no body to keep.
          applies: call.statusCode !== undefined,
        },
      ),
    };

    if (call.requestId === undefined) {
      this.collector.collect('http-client', payload);
    } else {
      // Read when the call was made: a channel's last message can arrive outside it.
      this.collector.collect('http-client', payload, call.requestId);
    }
  }

  // Default sensitive request params to mask
  private static readonly DEFAULT_SENSITIVE_REQUEST_PARAMS = [
    'password',
    'password_confirmation',
    'current_password',
    'new_password',
    'credit_card',
    'card_number',
    'cvv',
    'cvc',
    'pin',
    'ssn',
    'social_security',
    'secret',
  ];

  // Default sensitive response params to mask
  private static readonly DEFAULT_SENSITIVE_RESPONSE_PARAMS = [
    'access_token',
    'refresh_token',
    'api_key',
    'api_secret',
    'private_key',
    'secret',
    'token',
  ];

  /**
   * A call's headers, flattened to strings, with this watcher's own terms masked.
   *
   * `security.dataMasking.sensitiveHeaders` and its defaults are the
   * collector's to apply, as for every entry's headers. `sensitiveHeaders`
   * here adds to them for outgoing calls alone.
   */
  private captureHeaders(headers?: Record<string, unknown>): Record<string, string> | undefined {
    if (!headers) return undefined;

    const matchesHeader = (this.matchesHeader ??= createTermMatcher(
      this.config.sensitiveHeaders ?? [],
    ));
    const result: Record<string, string> = {};

    for (const [key, value] of Object.entries(headers)) {
      if (matchesHeader(key)) {
        result[key] = this.maskReplacement;
      } else if (typeof value === 'string') {
        result[key] = value;
      } else if (typeof value === 'number' || typeof value === 'boolean') {
        result[key] = String(value);
      } else if (Array.isArray(value)) {
        result[key] = value.join(', ');
      }
    }

    return Object.keys(result).length > 0 ? result : undefined;
  }

  // Maximum recursion depth for masking to prevent stack overflow
  private static readonly MAX_MASK_DEPTH = 10;

  /**
   * Recursively mask sensitive data in objects
   * Includes depth limiting to prevent stack overflow on deeply nested objects
   */
  /**
   * Replaces the values of fields a term covers.
   *
   * Through the collector's matcher, so a term means here what it means there.
   * This used to compare `key.toLowerCase()` against the raw terms, which only
   * matches the spelling the term happens to be written in: a reader who set
   * `sensitiveRequestParams: ['internal_ref']` for a payload holding
   * `internalRef` got the value recorded in full, and the collector's own
   * masking could not save them because the term was theirs, not one of its
   * defaults.
   */
  private maskSensitiveData(
    data: unknown,
    matches: (fieldName: string) => boolean,
    depth = 0,
  ): unknown {
    if (data === null || data === undefined) return data;
    if (typeof data !== 'object') return data;

    // Prevent stack overflow on deeply nested objects
    if (depth >= HttpClientWatcher.MAX_MASK_DEPTH) {
      return markStructure({ _truncated: true, _reason: 'max_depth_exceeded' }, OMITTED_VALUE);
    }

    if (Array.isArray(data)) {
      return data.map((item) => this.maskSensitiveData(item, matches, depth + 1));
    }

    const masked: Record<string, unknown> = {};

    for (const [key, value] of Object.entries(data as Record<string, unknown>)) {
      if (matches(key)) {
        masked[key] = this.maskReplacement;
      } else if (typeof value === 'object' && value !== null) {
        masked[key] = this.maskSensitiveData(value, matches, depth + 1);
      } else {
        masked[key] = value;
      }
    }

    return masked;
  }

  private captureBody(body: unknown, matches: (fieldName: string) => boolean): unknown {
    if (body === undefined || body === null) return undefined;

    // What the watcher wrote in place of a body it did not keep: masking would
    // copy it, and the copy would lose the mark that keeps `_size` NestLens's.
    if (typeof body === 'object' && structureOf(body)) return body;

    // Masked first, so what is measured is what would be recorded.
    return capturePayload(this.maskSensitiveData(body, matches), this.maxBodySize);
  }
}
