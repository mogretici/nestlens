import { Inject, Injectable, OnModuleInit, Optional, OnModuleDestroy } from '@nestjs/common';
import { DiscoveryService, ModuleRef, ModulesContainer } from '@nestjs/core';
import { CollectorService } from '../core/collector.service';
import { attachHosts } from './host-token';
import { EventWatcherConfig, NestLensConfig, NESTLENS_CONFIG } from '../nestlens.config';
import { EventEntry } from '../types';
import { resolveWatcherConfig } from './watcher-config';
import { ReportsWatcherStatus, WatcherStatus, hostWatcherStatus } from './watcher-status';
import { capturePayload } from './capture-payload';
import { WrappedMethods, wrapMethodPreservingShape } from './wrap-method';
import { InternalLogger } from '../core/internal-logger';

/**
 * The EventEmitter2 surface this watcher touches.
 *
 * `@nestjs/event-emitter` is an optional peer, so its types cannot be
 * imported — this describes the runtime shape.
 */
interface EventEmitterLike {
  emit(event: unknown, ...values: unknown[]): unknown;
  /** EventEmitter2's; a bare emitter has none, hence optional. */
  emitAsync?(event: unknown, ...values: unknown[]): unknown;
  listeners(event: string): unknown[];
}

function isEventEmitter(value: unknown): value is EventEmitterLike {
  return (
    !!value &&
    typeof value === 'object' &&
    typeof (value as EventEmitterLike).emit === 'function' &&
    typeof (value as EventEmitterLike).listeners === 'function'
  );
}

/** Where `@nestjs/event-emitter`'s `@OnEvent` records the events a method handles. */
const EVENT_LISTENER_METADATA = 'EVENT_LISTENER_METADATA';

/** What an emission said before its listeners ran. */
interface Emission {
  name: string;
  values: unknown[];
  listeners: string[];
}

// Token for injecting event emitter
export const NESTLENS_EVENT_EMITTER = Symbol('NESTLENS_EVENT_EMITTER');

@Injectable()
export class EventWatcher implements OnModuleInit, OnModuleDestroy, ReportsWatcherStatus {
  private readonly logger = new InternalLogger(EventWatcher.name);
  private readonly config: EventWatcherConfig;
  /** A watcher for each further host provided under the same token. */
  private siblings: EventWatcher[] = [];
  /** Gives back the hosts this watcher took; nothing, if it took none. */
  private releaseHosts: () => void = () => undefined;
  private wrapped?: WrappedMethods;

  constructor(
    private readonly collector: CollectorService,
    @Inject(NESTLENS_CONFIG)
    private readonly nestlensConfig: NestLensConfig,
    @Optional()
    @Inject(NESTLENS_EVENT_EMITTER)
    private eventEmitter?: unknown,
    @Optional()
    private readonly moduleRef?: ModuleRef,
    @Optional()
    private readonly discovery?: DiscoveryService,
    @Optional()
    private readonly modules?: ModulesContainer,
  ) {
    const watcherConfig = nestlensConfig.watchers?.event;
    this.config = resolveWatcherConfig(watcherConfig);
  }

  onModuleInit() {
    if (!this.config.enabled) {
      return;
    }

    const attached = attachHosts({
      injected: this.eventEmitter,
      moduleRef: this.moduleRef,
      token: NESTLENS_EVENT_EMITTER,
      logger: this.logger,
      watcher: 'EventWatcher',
      sibling: (host) =>
        new EventWatcher(
          this.collector,
          this.nestlensConfig,
          host as never,
          undefined,
          this.discovery,
          this.modules,
        ),
    });
    this.eventEmitter = attached.host as typeof this.eventEmitter;
    this.siblings = attached.siblings;
    this.releaseHosts = attached.release;

    // Check if event emitter was provided
    if (!this.eventEmitter) {
      // The status's sentence, so the two never disagree about what is needed.
      this.logger.debug(`EventWatcher: ${this.watcherStatus().reason}`);
      return;
    }

    this.setupInterceptors();
  }

  watcherStatus(): WatcherStatus {
    return hostWatcherStatus({
      enabled: this.config.enabled === true,
      page: 'watchers/event',
      section: 'provide-the-emitter-to-nestlens',
      recording: this.isRecording()
        ? 'Recording the event emitter provided under NESTLENS_EVENT_EMITTER.'
        : undefined,
      unusable: this.eventEmitter
        ? 'The object provided under NESTLENS_EVENT_EMITTER has no emit() or emitAsync() to record.'
        : undefined,
      missing: 'No event emitter is provided under NESTLENS_EVENT_EMITTER.',
    });
  }

  private isRecording(): boolean {
    return (this.wrapped?.size ?? 0) > 0 || this.siblings.some((sibling) => sibling.isRecording());
  }

  /**
   * Gives the emitter back when the module closes.
   *
   * The emitter belongs to the application and outlives this module, so a
   * wrapper left on it goes on recording through a collector that is gone —
   * and a process that builds the module more than once against the same
   * emitter, as tests and `nest start --hmr` do, wraps each round on top of the
   * last and records one entry per layer.
   */
  onModuleDestroy(): void {
    for (const sibling of this.siblings) sibling.onModuleDestroy();
    this.siblings = [];
    this.releaseHosts();
    this.releaseHosts = () => undefined;

    this.wrapped?.restore();
    this.wrapped = undefined;
  }

  /**
   * Wraps `emit` and `emitAsync`, so an entry's duration is the time the
   * listeners took.
   *
   * This used to listen with `onAny`, which EventEmitter2 calls before any
   * listener, and stop the clock at the next `setImmediate` — which measured
   * whatever ran until the event loop came round, including everything the
   * emitting code did after `emit()` returned, and none of what an `emitAsync`
   * listener awaited. Around the call, `emit` is timed until its synchronous
   * listeners return and `emitAsync` until every listener's promise settles.
   */
  private setupInterceptors(): void {
    const emitter = this.eventEmitter;
    if (!isEventEmitter(emitter)) return;

    this.wrapped = new WrappedMethods(emitter as unknown as Record<string, unknown>);

    for (const method of ['emit', 'emitAsync']) {
      this.wrapped.replace(method, (original) =>
        wrapMethodPreservingShape<typeof original, Emission | undefined>(
          original,
          ({ durationMs, context }) => {
            if (context) this.collectEntry(context, durationMs);
          },
          (args) => this.readEmission(args),
        ),
      );
    }

    this.logger.log('Event interceptors installed');
  }

  /** Read before the call: a `once` listener is gone by the time it returns. */
  private readEmission(args: unknown[]): Emission | undefined {
    const [event, ...values] = args;
    const name = Array.isArray(event) ? event.map(String).join('.') : String(event);

    if (this.config.ignoreEvents?.some((ignored) => name.includes(ignored))) {
      return undefined;
    }

    return { name, values, listeners: this.getListenerNames(name) };
  }

  /**
   * The emitter's listeners for an event, by name.
   *
   * `@nestjs/event-emitter` registers each `@OnEvent` method as an anonymous
   * arrow, and nothing on the arrow leads back to the method. So the event's
   * declared handlers name its anonymous listeners only when there are exactly
   * as many of each — then they are the same listeners, in some order. When
   * the counts differ, an arrow of the application's own is among them (or a
   * handler is registered some other way), and any assignment could label it
   * as a handler it is not: they are all left `anonymous`.
   */
  private getListenerNames(eventName: string): string[] {
    const emitter = this.eventEmitter;
    if (!isEventEmitter(emitter)) return [];

    try {
      const listeners = emitter.listeners(eventName);
      const anonymous = listeners.filter(
        (listener) => typeof listener === 'function' && !listener.name,
      ).length;
      const declared = anonymous === 0 ? [] : this.handlersOf(eventName, anonymous);
      const named = declared.length === anonymous ? [...declared] : [];

      return listeners.map((listener: unknown) => {
        if (typeof listener !== 'function') return 'unknown';
        if (listener.name) return listener.name;
        return named.shift() ?? 'anonymous';
      });
    } catch {
      return [];
    }
  }

  /** Every `@OnEvent` handler, `Class.method`, by the event it listens to. */
  private handlerNamesByEvent?: Map<string, string[]>;
  /** How many modules the container held when the handlers were last read. */
  private modulesAtScan?: number;

  /**
   * An event's declared handlers.
   *
   * Read once, and again only when there are fewer handlers than anonymous
   * listeners and the container has gained a module since — a lazily loaded
   * one, whose providers can declare handlers after the first emission. An
   * event named per entity (`user.42.updated`) or a `once()` listener added
   * per emission changes neither, so neither costs a scan of every provider.
   */
  private handlersOf(eventName: string, anonymous: number): string[] {
    const declared = this.handlerNames().get(eventName) ?? [];
    if (declared.length >= anonymous || this.modules?.size === this.modulesAtScan) {
      return declared;
    }

    this.handlerNamesByEvent = undefined;
    return this.handlerNames().get(eventName) ?? [];
  }

  /**
   * Read from `@nestjs/event-emitter`'s `EVENT_LISTENER_METADATA` on each
   * provider's methods — a list of `{ event }` from 2.0 on, one object before.
   * Inherited methods count, as they do for `MetadataScanner`, which is what
   * `@nestjs/event-emitter` registers handlers through. Event names given as a
   * list are joined with `.`, as an emission's are.
   */
  private handlerNames(): Map<string, string[]> {
    if (this.handlerNamesByEvent) return this.handlerNamesByEvent;

    const byEvent = new Map<string, string[]>();
    for (const wrapper of this.discovery?.getProviders() ?? []) {
      const instance = wrapper.instance as object | null | undefined;
      if (!instance || typeof instance !== 'object') continue;

      for (const [key, method] of methodsOf(instance)) {
        const metadata = Reflect.getMetadata(EVENT_LISTENER_METADATA, method) as unknown;
        const listeners = Array.isArray(metadata) ? metadata : metadata ? [metadata] : [];
        for (const listener of listeners) {
          const event = (listener as { event?: unknown } | null)?.event;
          if (event === undefined) continue;
          const name = Array.isArray(event) ? event.map(String).join('.') : String(event);
          const names = byEvent.get(name) ?? [];
          names.push(`${instance.constructor.name}.${key}`);
          byEvent.set(name, names);
        }
      }
    }

    this.handlerNamesByEvent = byEvent;
    this.modulesAtScan = this.modules?.size;
    return byEvent;
  }

  private collectEntry({ name, values, listeners }: Emission, duration: number): void {
    const payload: EventEntry['payload'] = {
      name,
      payload: this.capturePayload(values),
      listeners,
      duration,
    };

    this.collector.collect('event', payload);
  }

  private capturePayload(values: unknown[]): unknown {
    if (!values || values.length === 0) return undefined;

    // A single value is recorded as itself rather than as a list of one.
    return capturePayload(values.length === 1 ? values[0] : values, 64 * 1024);
  }
}

/**
 * An instance's methods, its own class's and every base class's, each name
 * once and resolved to the most derived definition. Read through property
 * descriptors, so no getter runs.
 */
const methodsOf = (instance: object): [string, (...args: unknown[]) => unknown][] => {
  const found = new Map<string, (...args: unknown[]) => unknown>();
  for (
    let prototype = Object.getPrototypeOf(instance) as object | null;
    prototype && prototype !== Object.prototype;
    prototype = Object.getPrototypeOf(prototype) as object | null
  ) {
    for (const key of Object.getOwnPropertyNames(prototype)) {
      if (key === 'constructor' || found.has(key)) continue;
      const value = Object.getOwnPropertyDescriptor(prototype, key)?.value as unknown;
      if (typeof value === 'function') found.set(key, value as (...args: unknown[]) => unknown);
    }
  }
  return [...found];
};
