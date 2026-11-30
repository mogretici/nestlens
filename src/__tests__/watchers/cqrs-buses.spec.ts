/**
 * The command watcher records all three buses of `@nestjs/cqrs`, found on its
 * own: the CommandBus, the QueryBus and the EventBus.
 *
 * Against the real package, in a real Nest application, so what is wrapped is
 * the bus CqrsModule provides and what is recorded is what a handler did. CI
 * pins the `@nestjs/cqrs` line that goes with each NestJS version; what only
 * one of them has is checked where it exists.
 */
import { afterEach, describe, expect, it, vi } from 'vitest';
import { Injectable, Module } from '@nestjs/common';
import { DiscoveryModule } from '@nestjs/core';
import { Test, TestingModule } from '@nestjs/testing';
import * as cqrs from '@nestjs/cqrs';
import {
  CommandBus,
  CommandHandler,
  CqrsModule,
  EventBus,
  EventsHandler,
  ICommandHandler,
  IEventHandler,
  IQueryHandler,
  QueryBus,
  QueryHandler,
} from '@nestjs/cqrs';
import { NestLensApiController } from '../../api/api.controller';
import { buildToolManifest } from '../../api/tools';
import { CollectorService } from '../../core/collector.service';
import { runInRequestContext } from '../../core/request-context';
import { MemoryStorage } from '../../core/storage/memory.storage';
import { NESTLENS_CONFIG, NestLensConfig } from '../../nestlens.config';
import { CommandEntry, Entry } from '../../types';
import { CommandWatcher, NESTLENS_COMMAND_BUS } from '../../watchers/command.watcher';

class ShipOrderCommand {
  constructor(readonly orderId: number) {}
}

class FindOrderQuery {
  constructor(readonly orderId: number) {}
}

class MissingOrderQuery {
  constructor(readonly orderId: number) {}
}

/** A handler that rejects with nothing at all: `throw undefined` is legal. */
class NothingThrownQuery {
  constructor(readonly orderId: number) {}
}

class OrderShippedEvent {
  constructor(readonly orderId: number) {}
}

class OrderPaidEvent {
  constructor(readonly orderId: number) {}
}

const handled: unknown[] = [];

@CommandHandler(ShipOrderCommand)
class ShipOrderHandler implements ICommandHandler<ShipOrderCommand> {
  constructor(private readonly events: EventBus) {}

  async execute(command: ShipOrderCommand): Promise<{ shipped: number }> {
    this.events.publish(new OrderShippedEvent(command.orderId));
    return { shipped: command.orderId };
  }
}

@QueryHandler(FindOrderQuery)
class FindOrderHandler implements IQueryHandler<FindOrderQuery> {
  async execute(query: FindOrderQuery): Promise<{ id: number; status: string }> {
    return { id: query.orderId, status: 'shipped' };
  }
}

@QueryHandler(MissingOrderQuery)
class MissingOrderHandler implements IQueryHandler<MissingOrderQuery> {
  async execute(query: MissingOrderQuery): Promise<never> {
    throw new Error(`order ${query.orderId} does not exist`);
  }
}

@QueryHandler(NothingThrownQuery)
class NothingThrownHandler implements IQueryHandler<NothingThrownQuery> {
  async execute(): Promise<never> {
    throw undefined;
  }
}

@EventsHandler(OrderShippedEvent, OrderPaidEvent)
class OrderEventsHandler implements IEventHandler<OrderShippedEvent | OrderPaidEvent> {
  handle(event: OrderShippedEvent | OrderPaidEvent): void {
    handled.push(event);
  }
}

@Module({
  imports: [CqrsModule],
  providers: [
    ShipOrderHandler,
    FindOrderHandler,
    MissingOrderHandler,
    NothingThrownHandler,
    OrderEventsHandler,
  ],
})
class OrdersModule {}

/** `CqrsModule.forRoot()` from 10 on; 9 has the module alone. */
const cqrsRoot = () =>
  typeof (CqrsModule as { forRoot?: unknown }).forRoot === 'function'
    ? CqrsModule.forRoot()
    : CqrsModule;

const modules: TestingModule[] = [];
const storages: MemoryStorage[] = [];

afterEach(async () => {
  for (const module of modules.splice(0)) await module.close();
  for (const storage of storages.splice(0)) await storage.close();
  handled.length = 0;
});

/** An application with CqrsModule in a feature module, and nothing provided to NestLens. */
const boot = async (
  config: NestLensConfig = { watchers: { command: true } },
  extraProviders: { provide: unknown; useExisting?: unknown; useValue?: unknown }[] = [],
) => {
  const storage = new MemoryStorage();
  await storage.initialize();
  storages.push(storage);
  const collector = new CollectorService(storage, config);

  const module = await Test.createTestingModule({
    imports: [DiscoveryModule, cqrsRoot(), OrdersModule],
    providers: [
      CommandWatcher,
      { provide: CollectorService, useValue: collector },
      { provide: NESTLENS_CONFIG, useValue: config },
      ...(extraProviders as never[]),
    ],
  }).compile();
  modules.push(module);
  await module.init();

  const entries = async (): Promise<CommandEntry[]> => {
    await collector.flush();
    const found = (await storage.find({ type: 'command' })) as Entry[];
    return (found as CommandEntry[]).sort((a, b) => (a.id ?? 0) - (b.id ?? 0));
  };

  return { module, entries, collector };
};

const own = (target: object, name: string): boolean =>
  Object.prototype.hasOwnProperty.call(target, name);

const summary = (entry: CommandEntry) => ({
  kind: entry.payload.kind,
  name: entry.payload.name,
  status: entry.payload.status,
});

describe('the CQRS buses, found with nothing provided to NestLens', () => {
  it('records a command, under kind "command"', async () => {
    const { module, entries } = await boot();

    const result = await module.get(CommandBus).execute(new ShipOrderCommand(7));

    expect(result).toEqual({ shipped: 7 });
    const commands = (await entries()).filter((entry) => entry.payload.kind === 'command');
    // One entry per execution, recorded when it settles: an `executing` entry
    // beside it was never updated, and doubled the QueryBus's volume.
    expect(commands.map(summary)).toEqual([
      { kind: 'command', name: 'ShipOrderCommand', status: 'completed' },
    ]);
    expect(commands[0]?.payload).toMatchObject({
      payload: { orderId: 7 },
      result: { shipped: 7 },
    });
  });

  it('records a query, with what it answered', async () => {
    const { module, entries } = await boot();

    const answer = await module.get(QueryBus).execute(new FindOrderQuery(3));

    expect(answer).toEqual({ id: 3, status: 'shipped' });
    const recorded = await entries();
    expect(recorded).toHaveLength(1);
    const [completed] = recorded;
    expect(completed?.payload).toMatchObject({
      kind: 'query',
      name: 'FindOrderQuery',
      status: 'completed',
      payload: { orderId: 3 },
      result: { id: 3, status: 'shipped' },
    });
    expect(
      typeof completed?.payload.duration === 'number' || completed?.payload.duration === undefined,
    ).toBe(true);
  });

  it('records a query that failed, and the caller still gets the error', async () => {
    const { module, entries } = await boot();

    await expect(module.get(QueryBus).execute(new MissingOrderQuery(9))).rejects.toThrow(
      'order 9 does not exist',
    );

    const failed = (await entries()).find((entry) => entry.payload.status === 'failed');
    expect(failed?.payload).toMatchObject({
      kind: 'query',
      name: 'MissingOrderQuery',
      error: 'order 9 does not exist',
    });
  });

  it('records a query whose handler threw undefined as failed, and the caller still gets undefined', async () => {
    const { module, entries } = await boot();

    const thrown = await module
      .get(QueryBus)
      .execute(new NothingThrownQuery(4))
      .then(
        () => 'resolved',
        (reason: unknown) => reason,
      );

    expect(thrown).toBeUndefined();
    expect((await entries()).map((entry) => entry.payload)).toEqual([
      expect.objectContaining({
        kind: 'query',
        name: 'NothingThrownQuery',
        status: 'failed',
        error: 'undefined',
      }),
    ]);
  });

  it('records an event once, when it is published, and its handler still runs', async () => {
    const { module, entries } = await boot();

    module.get(EventBus).publish(new OrderPaidEvent(5));

    await vi.waitFor(() => expect(handled).toEqual([new OrderPaidEvent(5)]));
    const events = await entries();
    expect(events.map(summary)).toEqual([
      { kind: 'event', name: 'OrderPaidEvent', status: 'completed' },
    ]);
    expect(events[0]?.payload.payload).toEqual({ orderId: 5 });
  });

  it('records each event of publishAll', async () => {
    const { module, entries } = await boot();

    module.get(EventBus).publishAll([new OrderPaidEvent(1), new OrderShippedEvent(1)]);

    await vi.waitFor(() => expect(handled).toHaveLength(2));
    expect((await entries()).map(summary)).toEqual([
      { kind: 'event', name: 'OrderPaidEvent', status: 'completed' },
      { kind: 'event', name: 'OrderShippedEvent', status: 'completed' },
    ]);
  });

  it('names no result as kept out of a published event, which has none', async () => {
    const { module, entries } = await boot({ watchers: { command: { captureResult: false } } });

    module.get(EventBus).publish(new OrderPaidEvent(5));
    module.get(EventBus).publishAll([new OrderShippedEvent(1)]);

    await vi.waitFor(() => expect(handled).toHaveLength(2));
    const events = await entries();
    expect(events).toHaveLength(2);
    for (const event of events) expect(event.payload).not.toHaveProperty('notCaptured');
  });

  it('still names the result a query kept out', async () => {
    const { module, entries } = await boot({ watchers: { command: { captureResult: false } } });

    await module.get(QueryBus).execute(new FindOrderQuery(3));

    expect((await entries())[0]?.payload.notCaptured).toEqual([
      { field: 'result', option: 'watchers.command.captureResult' },
    ]);
  });

  it('records the event a command handler publishes, beside the command', async () => {
    const { module, entries } = await boot();

    await module.get(CommandBus).execute(new ShipOrderCommand(2));

    expect((await entries()).map(summary)).toEqual([
      { kind: 'event', name: 'OrderShippedEvent', status: 'completed' },
      { kind: 'command', name: 'ShipOrderCommand', status: 'completed' },
    ]);
  });

  it('puts every entry on the request that dispatched it', async () => {
    const { module, entries } = await boot();

    await runInRequestContext('request-1', async () => {
      await module.get(QueryBus).execute(new FindOrderQuery(1));
      module.get(EventBus).publish(new OrderPaidEvent(1));
    });

    const recorded = await entries();
    expect(recorded.length).toBe(2);
    expect(recorded.map((entry) => entry.requestId)).toEqual(['request-1', 'request-1']);
  });

  it('wraps a bus once, though it is also provided under NESTLENS_COMMAND_BUS', async () => {
    const { module, entries } = await boot(undefined, [
      { provide: NESTLENS_COMMAND_BUS, useExisting: CommandBus },
    ]);

    await module.get(CommandBus).execute(new ShipOrderCommand(4));

    const commands = (await entries()).filter((entry) => entry.payload.kind === 'command');
    expect(commands).toHaveLength(1);
  });

  it('gives every bus back when the application closes', async () => {
    const { module } = await boot();
    const buses = [module.get(CommandBus), module.get(QueryBus), module.get(EventBus)];

    expect(buses.map((bus) => own(bus, 'execute') || own(bus, 'publish'))).toEqual([
      true,
      true,
      true,
    ]);

    await module.close();
    modules.splice(modules.indexOf(module), 1);

    expect(
      buses.map((bus) => ['execute', 'publish', 'publishAll'].some((name) => own(bus, name))),
    ).toEqual([false, false, false]);
  });

  it('records nothing with the watcher off, and leaves the buses alone', async () => {
    const { module, entries } = await boot({ watchers: { command: false } });

    await module.get(QueryBus).execute(new FindOrderQuery(1));

    expect(await entries()).toEqual([]);
    expect(own(module.get(QueryBus), 'execute')).toBe(false);
  });

  it('says it records all three buses', async () => {
    const { module } = await boot();

    expect(module.get(CommandWatcher).watcherStatus()).toMatchObject({
      state: 'recording',
      reason: expect.stringMatching(/CommandBus.*QueryBus.*EventBus/),
    });
  });
});

describe('every argument reaches the bus', () => {
  it('passes a query its context, and anything after it, untouched', async () => {
    const received: unknown[][] = [];
    const bus = {
      execute(this: unknown, ...args: unknown[]): Promise<unknown> {
        received.push([this, ...args]);
        return Promise.resolve('answered');
      },
    };
    const config = { watchers: { command: true } };
    const collector = { collect: vi.fn() } as unknown as CollectorService;
    const module = await Test.createTestingModule({
      imports: [DiscoveryModule],
      providers: [
        CommandWatcher,
        { provide: CollectorService, useValue: collector },
        { provide: NESTLENS_CONFIG, useValue: config },
        { provide: QueryBus, useValue: bus },
      ],
    }).compile();
    modules.push(module);
    await module.init();
    const query = new FindOrderQuery(1);
    const context = { id: 'request-42' };

    const result = await bus.execute(query, context, 'extra');

    expect(result).toBe('answered');
    expect(received).toEqual([[bus, query, context, 'extra']]);
  });

  it('passes an event its dispatcher and async contexts untouched', async () => {
    const received: unknown[][] = [];
    const bus = {
      publish(this: unknown, ...args: unknown[]): unknown {
        received.push([this, ...args]);
        return undefined;
      },
      publishAll(this: unknown, ...args: unknown[]): unknown {
        received.push([this, ...args]);
        return undefined;
      },
    };
    const module = await Test.createTestingModule({
      imports: [DiscoveryModule],
      providers: [
        CommandWatcher,
        { provide: CollectorService, useValue: { collect: vi.fn() } },
        { provide: NESTLENS_CONFIG, useValue: { watchers: { command: true } } },
        { provide: EventBus, useValue: bus },
      ],
    }).compile();
    modules.push(module);
    await module.init();
    const event = new OrderPaidEvent(1);

    bus.publish(event, 'dispatcher', 'async');
    bus.publishAll([event], 'dispatcher', 'async');

    expect(received).toEqual([
      [bus, event, 'dispatcher', 'async'],
      [bus, [event], 'dispatcher', 'async'],
    ]);
  });

  // `AsyncContext` arrived in @nestjs/cqrs 11; the 10 line, which CI pairs with
  // NestJS 9, has none.
  const AsyncContext = (cqrs as Record<string, unknown>).AsyncContext as
    ((new () => object) & { of(target: object): object | undefined }) | undefined;

  it.skipIf(!AsyncContext)(
    'hands the real EventBus the AsyncContext a caller gave it',
    async () => {
      const { module } = await boot();
      const context = new (AsyncContext as new () => object)();
      const event = new OrderPaidEvent(8);

      (module.get(EventBus).publish as (event: object, context: object) => unknown)(event, context);

      expect(AsyncContext?.of(event)).toBe(context);
    },
  );
});

@Injectable()
class Unrelated {}

describe('without @nestjs/cqrs in the application', () => {
  it('waits, and says what it is waiting for', async () => {
    const module = await Test.createTestingModule({
      imports: [DiscoveryModule],
      providers: [
        Unrelated,
        CommandWatcher,
        { provide: CollectorService, useValue: { collect: vi.fn() } },
        { provide: NESTLENS_CONFIG, useValue: { watchers: { command: true } } },
      ],
    }).compile();
    modules.push(module);
    await module.init();

    expect(module.get(CommandWatcher).watcherStatus()).toMatchObject({
      state: 'waiting',
      reason: expect.stringContaining('CqrsModule'),
    });
  });
});

describe('the kind, as a filter', () => {
  it('is a parameter of the cursor tool, so an agent can ask for queries or events', () => {
    const cursor = buildToolManifest([NestLensApiController]).tools.find(
      (tool) => tool.name === 'get_entries_with_cursor',
    );

    expect(cursor?.parameters.map((parameter) => parameter.name)).toContain('commandKinds');
    expect(cursor?.description).toContain('commandKinds');
  });
});
