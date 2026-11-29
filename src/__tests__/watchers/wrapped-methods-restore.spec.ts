/**
 * Giving a method back the way it was found: an inherited method stays
 * inherited.
 *
 * `WrappedMethods.replace` puts the wrapper on the object, and `restore` wrote
 * the original back on the object too. For a method an instance inherits —
 * every method of a class, which is how a Nest service, a mailer or an
 * EventEmitter2 has them — that left an own property behind: the object looked
 * the same to a caller, and stopped following its class. A method replaced on
 * the prototype afterwards (a test spy, a library patching its class, HMR
 * loading a new version of it) no longer reached the instance.
 *
 * The give-back spec beside this checks hosts written as object literals,
 * whose methods are their own, so it could not see it.
 */
import { describe, it, expect } from 'vitest';
import { CollectorService } from '../../core/collector.service';
import { NestLensConfig } from '../../nestlens.config';
import { WrappedMethods } from '../../watchers/wrap-method';
import { BatchWatcher } from '../../watchers/batch.watcher';
import { DumpWatcher } from '../../watchers/dump.watcher';
import { EventWatcher } from '../../watchers/event.watcher';
import { GateWatcher } from '../../watchers/gate.watcher';
import { MailWatcher } from '../../watchers/mail.watcher';
import { ViewWatcher } from '../../watchers/view.watcher';

const collector = {
  collect: async () => undefined,
  collectImmediate: async () => null,
} as unknown as CollectorService;

const config = (watchers: Record<string, unknown>): NestLensConfig =>
  ({ watchers }) as unknown as NestLensConfig;

interface Lifecycle {
  onModuleInit?: () => void | Promise<void>;
  onApplicationBootstrap?: () => void | Promise<void>;
  onModuleDestroy?: () => void | Promise<void>;
}

const lifecycle = async (watcher: Lifecycle): Promise<void> => {
  await watcher.onModuleInit?.();
  await watcher.onApplicationBootstrap?.();
  await watcher.onModuleDestroy?.();
};

const ownMethods = (host: object): string[] =>
  Object.getOwnPropertyNames(host).filter(
    (name) => typeof (host as Record<string, unknown>)[name] === 'function',
  );

describe('WrappedMethods.restore', () => {
  it('leaves an inherited method inherited', () => {
    class Service {
      run(): string {
        return 'original';
      }
    }
    const host = new Service();
    const wrapped = new WrappedMethods(host as unknown as Record<string, unknown>);

    wrapped.replace('run', (original) => () => `wrapped ${String(original())}`);
    expect(host.run()).toBe('wrapped original');
    wrapped.restore();

    expect(Object.prototype.hasOwnProperty.call(host, 'run')).toBe(false);
    Service.prototype.run = () => 'patched on the class';
    expect(host.run()).toBe('patched on the class');
  });

  it('puts an own method back as the same own property', () => {
    const run = (): string => 'own';
    const host: Record<string, unknown> = { run };
    const wrapped = new WrappedMethods(host);

    wrapped.replace('run', () => () => 'wrapped');
    wrapped.restore();

    expect(Object.getOwnPropertyDescriptor(host, 'run')).toEqual({
      value: run,
      writable: true,
      enumerable: true,
      configurable: true,
    });
  });
});

describe('the watchers that wrap a service given as a class instance', () => {
  class Mailer {
    async sendMail(): Promise<{ messageId: string }> {
      return { messageId: '1' };
    }
  }
  class Gate {
    check(): boolean {
      return true;
    }
    can(): boolean {
      return true;
    }
  }
  class Engine {
    render(): string {
      return '<html></html>';
    }
  }
  class Processor {
    async process(): Promise<{ processed: number }> {
      return { processed: 1 };
    }
  }
  /** The shape of EventEmitter2: its emitters live on the class. */
  class Emitter {
    emit(): boolean {
      return true;
    }
    async emitAsync(): Promise<unknown[]> {
      return [];
    }
    listeners(): unknown[] {
      return [];
    }
  }
  class Dumps {
    async export(): Promise<{ rows: number }> {
      return { rows: 1 };
    }
    async backup(): Promise<{ rows: number }> {
      return { rows: 1 };
    }
  }

  it.each([
    [
      'mail',
      () => new Mailer(),
      (host: unknown) => new MailWatcher(collector, config({ mail: true }), host as never),
    ],
    [
      'gate',
      () => new Gate(),
      (host: unknown) => new GateWatcher(collector, config({ gate: true }), host as never),
    ],
    [
      'view',
      () => new Engine(),
      (host: unknown) => new ViewWatcher(collector, config({ view: true }), host as never),
    ],
    [
      'batch',
      () => new Processor(),
      (host: unknown) => new BatchWatcher(collector, config({ batch: true }), host as never),
    ],
    [
      'dump',
      () => new Dumps(),
      (host: unknown) => new DumpWatcher(collector, config({ dump: true }), host as never),
    ],
    [
      'event',
      () => new Emitter(),
      (host: unknown) => new EventWatcher(collector, config({ event: true }), host as never),
    ],
  ] as const)('the %s watcher leaves no own method behind', async (_name, make, watch) => {
    const host = make();
    const before = ownMethods(host);

    await lifecycle(watch(host) as unknown as Lifecycle);

    expect(ownMethods(host)).toEqual(before);
  });
});
