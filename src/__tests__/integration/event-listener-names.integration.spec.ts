/**
 * An event's listeners are named by the handlers that declared them.
 *
 * `@nestjs/event-emitter` registers each `@OnEvent` method as an arrow
 * function that calls it, so the emitter's listeners have no names and every
 * entry the example recorded said `listeners: ["anonymous"]`. The handlers are
 * known from the decorator's metadata: `OrderListener.confirm` says what ran.
 *
 * `@nestjs/event-emitter` is not a dependency of this repository — its 12.x
 * admits NestJS 11 and 12 only, and the compatibility rows run 9 and 10 — so
 * this does what it does: the `EVENT_LISTENER_METADATA` array its `@OnEvent`
 * writes on a method, and an anonymous arrow per handler registered on the
 * emitter at bootstrap. The example application runs the real package, and
 * its e2e spec asserts the same names.
 *
 * Following AAA (Arrange-Act-Assert).
 */
import { describe, it, expect, afterEach, vi } from 'vitest';
import { EventEmitter } from 'events';
import { Injectable, Module, OnApplicationBootstrap } from '@nestjs/common';
import { DiscoveryService, DiscoveryModule, LazyModuleLoader } from '@nestjs/core';
import { Test, TestingModule } from '@nestjs/testing';
import { NestLensModule } from '../../nestlens.module';
import { CollectorService } from '../../core/collector.service';
import { STORAGE } from '../../core/storage';
import { NESTLENS_EVENT_EMITTER } from '../../watchers/event.watcher';
import type { EventEntry } from '../../types';

const EVENT_LISTENER_METADATA = 'EVENT_LISTENER_METADATA';

/** @nestjs/event-emitter's `@OnEvent`: one more `{ event }` on the method's list. */
const OnEvent =
  (event: string): MethodDecorator =>
  (_target, _key, descriptor) => {
    const listeners =
      Reflect.getMetadata(EVENT_LISTENER_METADATA, descriptor.value as object) ?? [];
    Reflect.defineMetadata(
      EVENT_LISTENER_METADATA,
      [...listeners, { event, options: undefined }],
      descriptor.value as object,
    );
    return descriptor;
  };

class EventEmitter2 extends EventEmitter {}

/** @nestjs/event-emitter's subscriber loader: an anonymous arrow per handler. */
@Injectable()
class SubscribersLoader implements OnApplicationBootstrap {
  constructor(
    private readonly discovery: DiscoveryService,
    private readonly emitter: EventEmitter2,
  ) {}

  onApplicationBootstrap(): void {
    for (const { instance } of this.discovery.getProviders()) {
      if (!instance || typeof instance !== 'object') continue;
      const keys = new Set<string>();
      for (
        let prototype = Object.getPrototypeOf(instance) as object | null;
        prototype && prototype !== Object.prototype;
        prototype = Object.getPrototypeOf(prototype) as object | null
      ) {
        for (const key of Object.getOwnPropertyNames(prototype)) keys.add(key);
      }
      for (const key of keys) {
        if (key === 'constructor') continue;
        const method = (instance as Record<string, unknown>)[key];
        if (typeof method !== 'function') continue;
        const listeners = Reflect.getMetadata(EVENT_LISTENER_METADATA, method) as
          { event: string }[] | undefined;
        for (const { event } of listeners ?? []) {
          this.emitter.on(event, (...args: unknown[]) =>
            (method as (...a: unknown[]) => unknown).apply(instance, args),
          );
        }
      }
    }
  }
}

@Injectable()
class OrderListener {
  @OnEvent('order.created')
  confirm(): void {}

  @OnEvent('order.shipped')
  @OnEvent('order.cancelled')
  notify(): void {}
}

/** A handler declared on a base class, as `MetadataScanner` finds it. */
abstract class AuditedListener {
  @OnEvent('order.shipped')
  audit(): void {}
}

@Injectable()
class ShippingListener extends AuditedListener {}

@Injectable()
class InventoryListener {
  @OnEvent('order.created')
  reserve(): void {}
}

@Module({
  imports: [NestLensModule.forRoot({ watchers: { event: true } }), DiscoveryModule],
  providers: [
    EventEmitter2,
    SubscribersLoader,
    OrderListener,
    InventoryListener,
    ShippingListener,
    { provide: NESTLENS_EVENT_EMITTER, useExisting: EventEmitter2 },
  ],
})
class AppModule {}

let moduleRef: TestingModule | undefined;

afterEach(async () => {
  await moduleRef?.close();
  moduleRef = undefined;
});

const listenersOf = async (emit: (emitter: EventEmitter2) => void): Promise<string[][]> => {
  moduleRef = await Test.createTestingModule({ imports: [AppModule] }).compile();
  await moduleRef.init();
  const emitter = moduleRef.get(EventEmitter2);

  emit(emitter);

  await (moduleRef.get(CollectorService) as unknown as { flush: () => Promise<void> }).flush();
  const storage = moduleRef.get(STORAGE) as {
    find: (filter: { type: string; limit: number }) => Promise<EventEntry[]>;
  };
  return (await storage.find({ type: 'event', limit: 10 })).map((e) => e.payload.listeners);
};

describe('the listeners of an event', () => {
  it('are the @OnEvent handlers, as class and method', async () => {
    const [listeners] = await listenersOf((emitter) => emitter.emit('order.created', {}));

    expect([...listeners].sort()).toEqual(['InventoryListener.reserve', 'OrderListener.confirm']);
  });

  it('name a handler under each event it listens to', async () => {
    const recorded = await listenersOf((emitter) => {
      emitter.emit('order.shipped', {});
      emitter.emit('order.cancelled', {});
    });

    expect(recorded).toHaveLength(2);
    expect(recorded.map((names) => [...names].sort())).toEqual(
      expect.arrayContaining([
        ['OrderListener.notify', 'ShippingListener.audit'],
        ['OrderListener.notify'],
      ]),
    );
  });

  it('keep the name of a listener registered by hand', async () => {
    const [listeners] = await listenersOf((emitter) => {
      emitter.on('order.created', function audit(): void {});
      emitter.emit('order.created', {});
    });

    expect([...listeners].sort()).toEqual([
      'InventoryListener.reserve',
      'OrderListener.confirm',
      'audit',
    ]);
  });

  // An anonymous arrow of the application's own cannot be told from the
  // handlers' arrows, and naming by position labelled it as one of them.
  it('are left anonymous where they cannot be told apart', async () => {
    const [listeners] = await listenersOf((emitter) => {
      emitter.prependListener('order.created', () => undefined);
      emitter.emit('order.created', {});
    });

    expect(listeners).toEqual(['anonymous', 'anonymous', 'anonymous']);
  });

  // A lazily loaded module's providers exist only once it is loaded, which can
  // be after the event's first emission, when the names were first read.
  it('name a handler of a module loaded after the first emission', async () => {
    @Injectable()
    class RefundListener {
      @OnEvent('order.refunded')
      refund(): void {}
    }

    @Module({ providers: [RefundListener] })
    class RefundsModule {}

    moduleRef = await Test.createTestingModule({ imports: [AppModule] }).compile();
    await moduleRef.init();
    const emitter = moduleRef.get(EventEmitter2);
    emitter.on('order.refunded', function audit(): void {});
    emitter.emit('order.refunded', { first: true });

    const loaded = await moduleRef.get(LazyModuleLoader).load(() => RefundsModule);
    const refunds = loaded.get(RefundListener);
    // What a subscriber loader does for a handler: an anonymous arrow.
    emitter.on('order.refunded', (...args: unknown[]) => refunds.refund(...(args as [])));
    emitter.emit('order.refunded', { first: false });

    await (moduleRef.get(CollectorService) as unknown as { flush: () => Promise<void> }).flush();
    const storage = moduleRef.get(STORAGE) as {
      find: (filter: { type: string; limit: number }) => Promise<EventEntry[]>;
    };
    const after = (await storage.find({ type: 'event', limit: 10 })).find(
      (e) => (e.payload.payload as { first?: boolean }).first === false,
    );

    expect(after?.payload.listeners).toEqual(['audit', 'RefundListener.refund']);
  });

  // The handlers are found by scanning every provider's methods, which is not
  // something to do per emission.
  it('are not looked for again for per-entity event names or once() listeners', async () => {
    moduleRef = await Test.createTestingModule({ imports: [AppModule] }).compile();
    await moduleRef.init();
    const emitter = moduleRef.get(EventEmitter2);
    emitter.emit('order.created', {});
    const scans = vi.spyOn(DiscoveryService.prototype, 'getProviders');

    for (let id = 0; id < 50; id += 1) {
      emitter.on(`user.${id}.updated`, () => undefined);
      emitter.emit(`user.${id}.updated`, { id });
      emitter.once('order.created', () => undefined);
      emitter.emit('order.created', {});
    }

    expect(scans).not.toHaveBeenCalled();
  });
});
