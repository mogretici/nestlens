/**
 * The command bus gets every argument it was given.
 *
 * `@nestjs/cqrs` 11 and later take a second argument, `execute(command,
 * context)`, an `AsyncContext` that carries request-scoped state to the
 * handler. The wrapper was written `async (command) => original(command)`,
 * so the context was dropped on the way through: measured with a bus that
 * reports what it receives, the handler got `undefined`.
 *
 * Following AAA (Arrange-Act-Assert).
 */
import { describe, it, expect, vi } from 'vitest';
import type { Mocked } from 'vitest';
import { Test } from '@nestjs/testing';
import { CollectorService } from '../../core/collector.service';
import { NESTLENS_CONFIG } from '../../nestlens.config';
import { CommandWatcher, NESTLENS_COMMAND_BUS } from '../../watchers/command.watcher';

class ShipOrderCommand {
  constructor(readonly orderId: number) {}
}

describe('a wrapped CommandBus', () => {
  it('passes the context, and anything after it, to the bus untouched', async () => {
    const received: unknown[][] = [];
    const bus = {
      execute(this: unknown, ...args: unknown[]): Promise<unknown> {
        received.push([this, ...args]);
        return Promise.resolve('shipped');
      },
    };
    const collector = { collect: vi.fn() } as unknown as Mocked<CollectorService>;
    const moduleRef = await Test.createTestingModule({
      providers: [
        CommandWatcher,
        { provide: CollectorService, useValue: collector },
        { provide: NESTLENS_CONFIG, useValue: { watchers: { command: true } } },
        { provide: NESTLENS_COMMAND_BUS, useValue: bus },
      ],
    }).compile();
    moduleRef.get(CommandWatcher).onModuleInit();
    const command = new ShipOrderCommand(7);
    const context = { id: 'request-42' };

    const result = await bus.execute(command, context, 'extra');

    expect(result).toBe('shipped');
    expect(received).toEqual([[bus, command, context, 'extra']]);
    expect(collector.collect).toHaveBeenCalledWith(
      'command',
      expect.objectContaining({ name: 'ShipOrderCommand', status: 'completed' }),
    );
  });
});
