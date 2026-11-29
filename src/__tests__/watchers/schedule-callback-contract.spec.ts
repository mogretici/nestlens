/**
 * Watching a cron job's callbacks changes nothing about them.
 *
 * The watcher wraps each callback a job holds to learn how it ended. The first
 * version attached its rejection handler to the callback's own promise and
 * returned that same promise. `cron` 2 and 3 (`@nestjs/schedule` 3 to 5) do
 * not catch an async callback without `waitForCompletion`, so a rejection
 * that would have been reported as `unhandledRejection` was handled by the
 * watcher and disappeared — measured on NestJS 9.4.3, @nestjs/schedule 3.0.4,
 * cron 2.4.3: three without NestLens, none with it. The wrapper now returns a
 * promise derived from the callback's, which rejects exactly when it does.
 *
 * Also here: callbacks added after the job was wrapped are watched and
 * survive the module closing, and a tick `cron` skips because the previous
 * `waitForCompletion` run is still going is not recorded as a run.
 *
 * The jobs are shaped like `cron` 3.5's, whose tick calls each callback and,
 * without `waitForCompletion`, ignores what it returns.
 *
 * Following AAA (Arrange-Act-Assert).
 */
import { describe, it, expect, beforeEach, afterEach } from 'vitest';
import { CollectorService } from '../../core/collector.service';
import { NestLensConfig } from '../../nestlens.config';
import { ScheduleWatcher } from '../../watchers/schedule.watcher';

type Callback = (...args: unknown[]) => unknown;

/** cron 3.5's `CronJob`, the parts the watcher and the tick touch. */
class Cron35Job {
  _callbacks: Callback[] = [];
  _isCallbackRunning = false;
  cronTime = { source: '0 * * * *' };
  context: unknown = undefined;

  constructor(
    onTick: Callback,
    readonly waitForCompletion = false,
  ) {
    this._callbacks.push(onTick);
  }

  addCallback(callback: Callback): void {
    this._callbacks.push(callback);
  }

  async fireOnTick(): Promise<void> {
    if (this.waitForCompletion && this._isCallbackRunning) return;
    this._isCallbackRunning = true;
    try {
      for (const callback of this._callbacks) {
        const result = callback.call(this.context);
        if (this.waitForCompletion) await result;
      }
    } catch {
      // cron hands it to the errorHandler; there is none here.
    } finally {
      this._isCallbackRunning = false;
    }
  }
}

interface Recorded {
  name: string;
  status: string;
  error?: string;
}

const settle = (ms = 30): Promise<void> => new Promise((resolve) => setTimeout(resolve, ms));

describe('a watched cron job', () => {
  let entries: Recorded[];
  let jobs: Map<string, Cron35Job>;
  let watcher: ScheduleWatcher;

  beforeEach(() => {
    entries = [];
    jobs = new Map();
    const registry = {
      getCronJobs: () => jobs,
      getIntervals: () => [],
      getTimeouts: () => [],
      addCronJob: (name: string, job: Cron35Job) => void jobs.set(name, job),
    };
    const collector = {
      collect: async (_type: string, payload: Recorded) => void entries.push(payload),
      collectImmediate: async () => null,
    } as unknown as CollectorService;
    watcher = new ScheduleWatcher(
      collector,
      { getProviders: () => [{ instance: registry }] } as never,
      { watchers: { schedule: true } } as unknown as NestLensConfig,
    );
    watcher.onApplicationBootstrap();
  });

  afterEach(() => watcher.onModuleDestroy());

  describe('whose async callback rejects, where cron does not catch it', () => {
    let listeners: NodeJS.UnhandledRejectionListener[];
    let unhandled: unknown[];

    // Vitest fails a run on an unhandled rejection, which is the very thing
    // this asserts happens; its listeners are set aside for the test.
    beforeEach(() => {
      unhandled = [];
      listeners = process.listeners('unhandledRejection');
      process.removeAllListeners('unhandledRejection');
      process.on('unhandledRejection', (reason) => void unhandled.push(reason));
    });

    afterEach(() => {
      process.removeAllListeners('unhandledRejection');
      for (const listener of listeners) process.on('unhandledRejection', listener);
    });

    it('still raises unhandledRejection, and is recorded failed', async () => {
      const boom = new Error('boom');
      jobs.set(
        'report',
        new Cron35Job(async () => {
          await settle(5);
          throw boom;
        }),
      );
      watcher.onApplicationBootstrap();

      await jobs.get('report')!.fireOnTick();
      await settle();

      expect(unhandled).toEqual([boom]);
      expect(entries.filter((e) => e.status !== 'started')).toEqual([
        expect.objectContaining({ name: 'report', status: 'failed', error: 'boom' }),
      ]);
    });
  });

  it('watches a callback added after it was wrapped', async () => {
    const job = new Cron35Job(() => undefined);
    jobs.set('nightly', job);
    watcher.onApplicationBootstrap();

    job.addCallback(() => {
      throw new Error('second callback failed');
    });
    await job.fireOnTick();
    await settle();

    expect(entries.filter((e) => e.status !== 'started')).toEqual([
      expect.objectContaining({ status: 'failed', error: 'second callback failed' }),
    ]);
  });

  it('gives back a callback added after wrapping, and its own callbacks', () => {
    const first: Callback = () => undefined;
    const job = new Cron35Job(first);
    jobs.set('nightly', job);
    watcher.onApplicationBootstrap();
    const later: Callback = () => undefined;
    job.addCallback(later);

    watcher.onModuleDestroy();

    expect(job._callbacks).toEqual([first, later]);
  });

  it('does not record a tick cron skips while the previous run is still going', async () => {
    let release!: () => void;
    const job = new Cron35Job(() => new Promise<void>((resolve) => (release = resolve)), true);
    jobs.set('long', job);
    watcher.onApplicationBootstrap();

    const first = job.fireOnTick();
    await settle(5);
    await job.fireOnTick();
    release();
    await first;
    await settle();

    expect(entries.map((e) => e.status)).toEqual(['started', 'completed']);
  });

  // A PrismaPromise and its kind run when `then` is called. cron 2 and 3 do
  // not call it without waitForCompletion, so neither may the watcher.
  describe('whose callback returns a lazy thenable', () => {
    const lazy = (): { then: (ok: (v: unknown) => unknown) => unknown; ran: number } => {
      const thenable = {
        ran: 0,
        then(ok: (v: unknown) => unknown) {
          thenable.ran += 1;
          return Promise.resolve('ran').then(ok);
        },
      };
      return thenable;
    };

    it('does not run it where cron would not', async () => {
      const result = lazy();
      jobs.set('lazy', new Cron35Job(() => result));
      watcher.onApplicationBootstrap();

      await jobs.get('lazy')!.fireOnTick();
      await settle();

      expect(result.ran).toBe(0);
      expect(entries.map((e) => e.status)).toEqual(['started', 'completed']);
    });

    it('runs it once, and watches it, where cron awaits it', async () => {
      const result = lazy();
      jobs.set('lazy', new Cron35Job(() => result, true));
      watcher.onApplicationBootstrap();

      await jobs.get('lazy')!.fireOnTick();
      await settle();

      expect(result.ran).toBe(1);
      expect(entries.map((e) => e.status)).toEqual(['started', 'completed']);
    });
  });

  // cron 4.4 (what @nestjs/schedule 6 and 12 pin) calls `catch` on a thenable a
  // callback returns when it does not wait for it, and hands the rejection to
  // its errorHandler (job.js:126-139). The thenable runs either way, so its
  // outcome is watched, through what cron calls, and it runs once.
  describe('on cron 4, which calls catch on a returned thenable', () => {
    class Cron4Job extends Cron35Job {
      errorHandler?: (error: unknown) => void;

      async fireOnTick(): Promise<void> {
        if (this.waitForCompletion && this._isCallbackRunning) return;
        this._isCallbackRunning = true;
        try {
          for (const callback of this._callbacks) {
            const result = callback.call(this.context) as { then?: unknown; catch?: unknown };
            if (result && typeof result === 'object' && typeof result.then === 'function') {
              if (this.waitForCompletion) await result;
              else
                (result as Promise<unknown>).catch((error: unknown) => this.errorHandler?.(error));
            }
          }
        } catch (error) {
          this.errorHandler?.(error);
        } finally {
          this._isCallbackRunning = false;
        }
      }
    }

    it('records a lazy thenable that rejects as failed, runs it once, and cron still gets the error', async () => {
      let ran = 0;
      const rejecting = {
        then(ok: (v: unknown) => unknown, fail: (e: unknown) => unknown) {
          ran += 1;
          return Promise.reject(new Error('query failed')).then(ok, fail);
        },
        catch(fail: (e: unknown) => unknown) {
          return this.then((v) => v, fail);
        },
      };
      const handled: unknown[] = [];
      const job = new Cron4Job(() => rejecting);
      job.errorHandler = (error) => void handled.push(error);
      jobs.set('cron4', job);
      watcher.onApplicationBootstrap();

      await job.fireOnTick();
      await settle();

      expect(ran).toBe(1);
      expect(handled).toEqual([expect.objectContaining({ message: 'query failed' })]);
      expect(entries.filter((e) => e.status !== 'started')).toEqual([
        expect.objectContaining({ status: 'failed', error: 'query failed' }),
      ]);
    });
  });
});
