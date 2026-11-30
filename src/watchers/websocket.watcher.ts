import {
  CallHandler,
  ExecutionContext,
  Inject,
  Injectable,
  NestInterceptor,
  OnModuleDestroy,
  Optional,
} from '@nestjs/common';
import { DiscoveryService } from '@nestjs/core';
import { Observable } from 'rxjs';
import { finalize, tap } from 'rxjs/operators';
import { CollectorService } from '../core/collector.service';
import {
  GATEWAY_METADATA_KEY,
  MESSAGE_MAPPING_METADATA_KEY,
  MESSAGE_METADATA_KEY,
} from '../core/nest-metadata-keys';
import { newRequestId } from '../core/request-context';
import { WebSocketEntry } from '../types';
import { NestLensConfig, NESTLENS_CONFIG, WebSocketWatcherConfig } from '../nestlens.config';
import { capturePayload } from './capture-payload';
import { notCaptured } from './not-captured';
import { NPlusOneDetector, nPlusOneOf } from './query/n-plus-one-detector';
import { ExceptionWatcher } from './exception.watcher';
import {
  bindInterceptor,
  inRequestContext,
  methodsMarkedWith,
  providerClasses,
} from './handler-interceptor';
import { patternText } from './message-context';
import { ThrownMasking, describeThrown, thrownMaskingFor } from './thrown-value';
import { resolveWatcherConfig } from './watcher-config';
import { ReportsWatcherStatus, WatcherStatus, switchedOff, watcherDocs } from './watcher-status';

const DEFAULT_MAX_PAYLOAD = 64 * 1024;

/** What NestLens reads off a client, whichever adapter made it. */
interface ClientLike {
  /** Socket.IO's socket id. */
  id?: unknown;
  /** Socket.IO's namespace. */
  nsp?: { name?: unknown };
  /** Socket.IO's handshake. */
  handshake?: { address?: unknown };
  /** A `ws` WebSocket's ready state, which a Socket.IO socket does not have. */
  readyState?: unknown;
  send?: unknown;
}

const describeClient = (
  client: unknown,
): Pick<WebSocketEntry['payload'], 'adapter' | 'namespace' | 'clientId' | 'ip'> => {
  if (typeof client !== 'object' || client === null) return {};

  const socket = client as ClientLike;
  if (socket.nsp && typeof socket.id === 'string') {
    return {
      adapter: 'socket.io',
      namespace: typeof socket.nsp.name === 'string' ? socket.nsp.name : undefined,
      clientId: socket.id,
      ip: typeof socket.handshake?.address === 'string' ? socket.handshake.address : undefined,
    };
  }

  // The test Nest's own BaseWsExceptionFilter uses to tell the two apart.
  if (typeof socket.readyState === 'number' && typeof socket.send === 'function') {
    return { adapter: 'ws' };
  }

  return {};
};

/**
 * Records every message a WebSocket gateway's `@SubscribeMessage` handler
 * receives, on the Socket.IO and the `ws` adapters, with what it returned or
 * why it failed.
 *
 * Bound to each handler as the message watcher is to a microservice's, and in
 * a request context of its own per message. A gateway gets no global
 * exception filter at all, so the exception a handler throws is recorded from
 * here; Nest's answer to the client is left exactly as it was.
 */
@Injectable()
export class WebSocketWatcher implements NestInterceptor, OnModuleDestroy, ReportsWatcherStatus {
  private readonly config: WebSocketWatcherConfig & { enabled: boolean };
  private readonly masking: ThrownMasking;
  private readonly handlers: number;
  private readonly unbind: () => void;

  constructor(
    private readonly collector: CollectorService,
    @Inject(NESTLENS_CONFIG)
    nestlensConfig: NestLensConfig,
    discovery: DiscoveryService,
    @Optional()
    private readonly exceptions?: ExceptionWatcher,
    @Optional()
    private readonly nPlusOne?: NPlusOneDetector,
  ) {
    this.config = resolveWatcherConfig(nestlensConfig.watchers?.websocket);
    this.masking = thrownMaskingFor(nestlensConfig);

    const gateways = [...providerClasses(discovery)].filter((type) =>
      Reflect.hasMetadata(GATEWAY_METADATA_KEY, type),
    );
    const methods = this.config.enabled
      ? methodsMarkedWith(gateways, MESSAGE_MAPPING_METADATA_KEY)
      : new Set<never>();
    this.handlers = methods.size;
    this.unbind = bindInterceptor(methods, this);
  }

  watcherStatus(): WatcherStatus {
    if (!this.config.enabled) return switchedOff(watcherDocs('watchers/websocket'));

    if (this.handlers === 0) {
      return {
        state: 'waiting',
        reason:
          'No @WebSocketGateway provider has a @SubscribeMessage handler, so there is no message to record.',
        docs: watcherDocs('watchers/websocket#what-it-records'),
      };
    }

    return {
      state: 'recording',
      reason: `Bound to ${this.handlers} @SubscribeMessage handler${this.handlers === 1 ? '' : 's'}.`,
      docs: watcherDocs('watchers/websocket'),
    };
  }

  onModuleDestroy(): void {
    this.unbind();
  }

  intercept(context: ExecutionContext, next: CallHandler): Observable<unknown> {
    if (context.getType<string>() !== 'ws') return next.handle();

    const handler = context.getHandler();
    const event = patternText(Reflect.getMetadata(MESSAGE_METADATA_KEY, handler));
    if (this.config.ignoreEvents?.includes(event)) return next.handle();

    const requestId = newRequestId();
    const gateway = context.getClass().name;
    const rawData = context.getArgByIndex(1) as unknown;
    const data = this.config.captureData === false ? undefined : this.capture(rawData);
    const client = describeClient(context.getArgByIndex(0));
    const started = Date.now();

    let response: unknown;
    let failure: unknown;
    let failed = false;

    const handled = inRequestContext(requestId, next);

    return handled.pipe(
      tap({
        next: (value) => {
          response = value;
        },
        error: (thrown: unknown) => {
          failed = true;
          failure = thrown;
          this.exceptions?.recordOutsideHttp(
            thrown,
            { type: 'websocket', pattern: event, data },
            undefined,
            requestId,
          );
        },
      }),
      finalize(() => {
        const payload: WebSocketEntry['payload'] = {
          event,
          gateway,
          handler: `${gateway}.${handler.name}`,
          ...client,
          data,
          response:
            failed || this.config.captureResponse === false ? undefined : this.capture(response),
          status: failed ? 'failed' : 'completed',
          error: failed ? describeThrown(failure, this.masking).message : undefined,
          duration: Date.now() - started,
          ...nPlusOneOf(this.nPlusOne, requestId),
          ...notCaptured(
            {
              field: 'data',
              option: 'watchers.websocket.captureData',
              on: this.config.captureData !== false,
            },
            {
              field: 'response',
              option: 'watchers.websocket.captureResponse',
              on: this.config.captureResponse !== false,
              // A failed handler answered with its error.
              applies: !failed,
            },
          ),
        };

        this.collector.collect('websocket', payload, requestId);
      }),
    );
  }

  private capture(value: unknown): unknown {
    return capturePayload(value, this.config.maxPayloadSize ?? DEFAULT_MAX_PAYLOAD);
  }
}
