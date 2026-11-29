/**
 * Watching a cron job never changes what happens to the value its callback
 * returns — measured against real `cron` releases.
 *
 * A lazy thenable (a PrismaPromise runs its query only when `then` or `catch`
 * is called) is run by `cron` only where `cron` consumes it: with
 * `waitForCompletion`, or without it from cron 4.3.4 on, which calls `catch`
 * on it. cron 3.4 to 4.3.3 give every job an `errorHandler` field but never
 * touch the value; reading that field as "cron consumes it" made the watcher
 * run a PrismaPromise those versions never would, and its rejection went
 * unhandled. The watcher reads the version of the `cron` the job comes from.
 *
 * For each release: the thenable is run exactly as often, and a rejection is
 * handled exactly as, without NestLens; where cron consumes it, the run is
 * recorded failed. The releases are installed outside the repository, so
 * this runs where `NESTLENS_CRON_DIRS` names them (directories, `:`-separated,
 * each with `node_modules/cron`); the installed cron 4.4.0 is always run.
 *
 * Following AAA (Arrange-Act-Assert).
 */
import { describe, it, expect, beforeEach, afterEach } from 'vitest';
import { createRequire } from 'module';
import { join } from 'path';
import { CollectorService } from '../../core/collector.service';
import { NestLensConfig } from '../../nestlens.config';
import { ScheduleWatcher } from '../../watchers/schedule.watcher';

interface CronModule {
  CronJob: {
    from(options: Record<string, unknown>): {
      fireOnTick(): Promise<void>;
    };
  };
}

const installed = (directory: string): { version: string; cron: CronModule } => {
  const load = createRequire(join(directory, 'package.json'));
  return {
    version: (load('cron/package.json') as { version: string }).version,
    cron: load('cron') as CronModule,
  };
};

const releases = [
  installed(join(__dirname, '..', '..', '..')),
  ...(process.env.NESTLENS_CRON_DIRS ?? '').split(':').filter(Boolean).map(installed),
];

const consumes = (version: string): boolean => {
  const [major, minor, patch] = version.split('.').map(Number);
  return major > 4 || (major === 4 && (minor > 3 || (minor === 3 && patch >= 4)));
};

interface Outcome {
  ran: number;
  unhandled: string[];
  handled: string[];
  recorded: string[];
}

let listeners: NodeJS.UnhandledRejectionListener[];
let unhandled: string[];

// Vitest fails a run on an unhandled rejection, which is part of what this
// compares; its listeners are set aside for each test.
beforeEach(() => {
  unhandled = [];
  listeners = process.listeners('unhandledRejection');
  process.removeAllListeners('unhandledRejection');
  process.on('unhandledRejection', (reason) => void unhandled.push(String(reason)));
});

afterEach(() => {
  process.removeAllListeners('unhandledRejection');
  for (const listener of listeners) process.on('unhandledRejection', listener);
});

const run = async (
  cron: CronModule,
  watched: boolean,
  waitForCompletion: boolean,
): Promise<Outcome> => {
  let ran = 0;
  const handled: string[] = [];
  const recorded: string[] = [];
  const lazy = {
    then(ok: (v: unknown) => unknown, fail: (e: unknown) => unknown) {
      ran += 1;
      return Promise.reject(new Error('lazy query failed')).then(ok, fail);
    },
    catch(fail: (e: unknown) => unknown) {
      return this.then((v) => v, fail);
    },
  };
  const job = cron.CronJob.from({
    cronTime: '0 0 1 1 *',
    onTick: () => lazy,
    waitForCompletion,
    errorHandler: (error: unknown) => void handled.push(String(error)),
  });

  let watcher: ScheduleWatcher | undefined;
  if (watched) {
    const jobs = new Map([['job', job]]);
    watcher = new ScheduleWatcher(
      {
        collect: async (_type: string, payload: { status: string }) =>
          void recorded.push(payload.status),
      } as unknown as CollectorService,
      {
        getProviders: () => [
          {
            instance: {
              getCronJobs: () => jobs,
              getIntervals: () => [],
              getTimeouts: () => [],
              addCronJob: () => undefined,
            },
          },
        ],
      } as never,
      { watchers: { schedule: true } } as unknown as NestLensConfig,
    );
    watcher.onApplicationBootstrap();
  }

  await job.fireOnTick();
  await new Promise((resolve) => setTimeout(resolve, 30));
  watcher?.onModuleDestroy();

  const outcome = { ran, unhandled: [...unhandled], handled, recorded };
  unhandled.length = 0;
  return outcome;
};

describe.each(releases.map(({ version, cron }) => [version, cron] as const))(
  'a lazy thenable that rejects, on cron %s',
  (version, cron) => {
    it.each([false, true])(
      'is run and handled as without NestLens, and recorded right (waitForCompletion %s)',
      async (waitForCompletion) => {
        const without = await run(cron, false, waitForCompletion);
        const withNestLens = await run(cron, true, waitForCompletion);

        expect({ ...withNestLens, recorded: undefined }).toEqual({
          ...without,
          recorded: undefined,
        });
        const observed = waitForCompletion || consumes(version);
        expect(withNestLens.recorded.filter((s) => s !== 'started')).toEqual([
          observed ? 'failed' : 'completed',
        ]);
      },
    );
  },
);
