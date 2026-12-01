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
  EVENT_PATTERN_HANDLER,
  PATTERN_HANDLER_METADATA_KEY,
  PATTERN_METADATA_KEY,
} from '../core/nest-metadata-keys';
import { newRequestId } from '../core/request-context';
import { MessageEntry, MessageTransportContext } from '../types';
import { MessageWatcherConfig, NestLensConfig, NESTLENS_CONFIG } from '../nestlens.config';
import { capturePayload } from './capture-payload';
import { notCaptured } from './not-captured';
import { NPlusOneDetector, nPlusOneOf } from './query/n-plus-one-detector';
import { ExceptionWatcher } from './exception.watcher';
import {
  bindInterceptor,
  controllerClasses,
  inRequestContext,
  methodsMarkedWith,
} from './handler-interceptor';
import { DescribedMessage, describeMessage, grpcMethodOf, patternText } from './message-context';
import { ThrownMasking, describeThrown, thrownMaskingFor } from './thrown-value';
import { resolveWatcherConfig } from './watcher-config';
import { ReportsWatcherStatus, WatcherStatus, switchedOff, watcherDocs } from './watcher-status';

const DEFAULT_MAX_PAYLOAD = 64 * 1024;

/**
 * Records every message a microservice handler receives — `@MessagePattern`
 * and `@EventPattern`, on any transport — with what it answered or why it
 * failed.
 *
 * Bound to each handler as a method interceptor rather than installed as a
 * global one; see `bindInterceptor` for why the global list does not reach a
 * hybrid application's microservice. Each message runs in a request context of
 * its own, so a query, a log line or an outgoing call the handler makes is
 * attributed to the message the way it would be to an HTTP request.
 */
@Injectable()
export class MessageWatcher implements NestInterceptor, OnModuleDestroy, ReportsWatcherStatus {
  private readonly config: MessageWatcherConfig & { enabled: boolean };
  private readonly handlers: number;
  private readonly masking: ThrownMasking;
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
    this.config = resolveWatcherConfig(nestlensConfig.watchers?.message);
    this.masking = thrownMaskingFor(nestlensConfig);

    // Here, not in a lifecycle hook: `connectMicroservice()` builds the
    // handlers before `onModuleInit` runs.
    const methods = this.config.enabled
      ? methodsMarkedWith(controllerClasses(discovery), PATTERN_HANDLER_METADATA_KEY)
      : new Set<never>();
    this.handlers = methods.size;
    this.unbind = bindInterceptor(methods, this);
  }

  watcherStatus(): WatcherStatus {
    if (!this.config.enabled) return switchedOff(watcherDocs('watchers/message'));

    if (this.handlers === 0) {
      return {
        state: 'waiting',
        reason:
          'No controller has a @MessagePattern or @EventPattern handler, so there is no message to record.',
        docs: watcherDocs('watchers/message#what-it-records'),
      };
    }

    return {
      state: 'recording',
      reason: `Bound to ${this.handlers} @MessagePattern and @EventPattern handler${this.handlers === 1 ? '' : 's'}, on every transport.`,
      docs: watcherDocs('watchers/message'),
    };
  }

  onModuleDestroy(): void {
    this.unbind();
  }

  intercept(context: ExecutionContext, next: CallHandler): Observable<unknown> {
    if (context.getType<string>() !== 'rpc') return next.handle();

    const handler = context.getHandler();
    const described = describeMessage(context);
    const declared = this.declaredPattern(handler as unknown as object);
    const pattern = described.pattern ?? patternText(declared);

    if (this.config.ignorePatterns?.includes(pattern)) return next.handle();

    const requestId = newRequestId();
    const kind: MessageEntry['payload']['kind'] =
      Reflect.getMetadata(PATTERN_HANDLER_METADATA_KEY, handler) === EVENT_PATTERN_HANDLER
        ? 'event'
        : 'request';
    const message = context.getArgByIndex(1) as unknown;
    const data =
      this.config.captureData === false ? undefined : this.capture(context.getArgByIndex(0));
    const transportContext = this.transportContext(described, declared);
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
            { type: 'message', pattern, transport: described.transport, data },
            typeof message === 'object' && message !== null ? message : undefined,
            requestId,
          );
        },
      }),
      finalize(() => {
        const payload: MessageEntry['payload'] = {
          transport: described.transport,
          pattern,
          kind,
          handler: `${context.getClass().name}.${handler.name}`,
          data,
          response:
            failed || this.config.captureResponse === false ? undefined : this.capture(response),
          status: failed ? 'failed' : 'completed',
          error: failed ? describeThrown(failure, this.masking).message : undefined,
          duration: Date.now() - started,
          ...nPlusOneOf(this.nPlusOne, requestId),
          context: transportContext,
          ...notCaptured(
            {
              field: 'data',
              option: 'watchers.message.captureData',
              on: this.config.captureData !== false,
            },
            {
              field: 'response',
              option: 'watchers.message.captureResponse',
              on: this.config.captureResponse !== false,
              // An event handler answers nothing, and a failed one answered
              // with its error.
              applies: kind === 'request' && !failed,
            },
          ),
        };

        this.collector.collect('message', payload, requestId);
      }),
    );
  }

  /**
   * What the transport said, and a gRPC call's service and method. Its
   * headers are masked by the collector, as every entry's are.
   */
  private transportContext(
    described: DescribedMessage,
    declared: unknown,
  ): MessageTransportContext | undefined {
    const context: MessageTransportContext = {
      ...described.context,
      ...(described.transport === 'grpc' ? grpcMethodOf(declared) : {}),
    };
    const kept = Object.entries(context).filter(([, value]) => value !== undefined);

    return kept.length > 0 ? (Object.fromEntries(kept) as MessageTransportContext) : undefined;
  }

  private declaredPattern(handler: object): unknown {
    const patterns = Reflect.getMetadata(PATTERN_METADATA_KEY, handler) as unknown[] | undefined;
    return patterns?.length === 1 ? patterns[0] : patterns;
  }

  private capture(value: unknown): unknown {
    return capturePayload(value, this.config.maxPayloadSize ?? DEFAULT_MAX_PAYLOAD);
  }
}
