/**
 * An async cron job that fails is recorded as failed, however it is set up.
 *
 * The watcher learned of a failed tick from the job's `errorHandler`, which
 * `cron` calls for an async callback's rejection only once it settles. With
 * `waitForCompletion` that is inside the tick, and the run was recorded
 * `failed`. Without it — the default — `cron` returns from the tick at once and
 * reports the rejection later: measured, the run was recorded `completed` in
 * 1 ms and the error was lost. The outcome is now taken from the callback
 * itself, and the duration runs until it settles.
 *
 * Real `cron`, real `@nestjs/schedule`, the jobs added with
 * `SchedulerRegistry.addCronJob()` — the form whose failures reach the watcher.
 *
 * Following AAA (Arrange-Act-Assert).
 */
import { describe, it, expect, afterEach } from 'vitest';
import { Module } from '@nestjs/common';
import { Test, TestingModule } from '@nestjs/testing';
import { ScheduleModule, SchedulerRegistry } from '@nestjs/schedule';
import { CronJob } from 'cron';
import { NestLensModule } from '../../nestlens.module';
import { CollectorService } from '../../core/collector.service';
import { STORAGE } from '../../core/storage';
import type { ScheduleEntry } from '../../types';

@Module({
  imports: [NestLensModule.forRoot({ watchers: { schedule: true } }), ScheduleModule.forRoot()],
})
class AppModule {}

let moduleRef: TestingModule | undefined;

afterEach(async () => {
  await moduleRef?.close();
  moduleRef = undefined;
});

const runs = async (name: string): Promise<ScheduleEntry['payload'][]> => {
  const ref = moduleRef as TestingModule;
  await (ref.get(CollectorService) as unknown as { flush: () => Promise<void> }).flush();
  const storage = ref.get(STORAGE) as {
    find: (filter: { type: string; limit: number }) => Promise<ScheduleEntry[]>;
  };
  return (await storage.find({ type: 'schedule', limit: 100 }))
    .map((entry) => entry.payload)
    .filter((payload) => payload.name === name && payload.status !== 'started');
};

const fire = async (
  waitForCompletion: boolean,
  onTick: () => void | Promise<void>,
): Promise<ScheduleEntry['payload'][]> => {
  moduleRef = await Test.createTestingModule({ imports: [AppModule] }).compile();
  await moduleRef.init();
  const name = `report-wait-${waitForCompletion}`;
  const job = CronJob.from({
    cronTime: '0 0 1 1 *',
    onTick,
    waitForCompletion,
    errorHandler: () => undefined,
  });
  moduleRef.get(SchedulerRegistry).addCronJob(name, job);

  await job.fireOnTick();
  await new Promise((resolve) => setTimeout(resolve, 60));
  return runs(name);
};

const failsAfter20ms = async (): Promise<void> => {
  await new Promise((resolve) => setTimeout(resolve, 20));
  throw new Error('the warehouse refused the upload');
};

describe('an async cron job added to the registry', () => {
  it.each([true, false])(
    'is recorded failed, with its error and how long it ran, when waitForCompletion is %s',
    async (waitForCompletion) => {
      const [run, ...more] = await fire(waitForCompletion, failsAfter20ms);

      expect(more).toEqual([]);
      expect(run).toMatchObject({
        status: 'failed',
        error: 'the warehouse refused the upload',
      });
      expect(run.duration).toBeGreaterThanOrEqual(15);
    },
  );

  it.each([true, false])(
    'is recorded completed, timed to when it settled, when waitForCompletion is %s',
    async (waitForCompletion) => {
      const [run, ...more] = await fire(waitForCompletion, async () => {
        await new Promise((resolve) => setTimeout(resolve, 20));
      });

      expect(more).toEqual([]);
      expect(run.status).toBe('completed');
      expect(run.duration).toBeGreaterThanOrEqual(15);
    },
  );

  it('is recorded failed when its callback throws before returning', async () => {
    const [run] = await fire(false, () => {
      throw new Error('no connection');
    });

    expect(run).toMatchObject({ status: 'failed', error: 'no connection' });
  });

  it('gets its own callbacks back when the application closes', async () => {
    moduleRef = await Test.createTestingModule({ imports: [AppModule] }).compile();
    await moduleRef.init();
    const onTick = (): void => undefined;
    const job = CronJob.from({ cronTime: '0 0 1 1 *', onTick });
    moduleRef.get(SchedulerRegistry).addCronJob('given-back', job);
    const callbacks = (job as unknown as { _callbacks: unknown[] })._callbacks;
    expect(callbacks[0]).not.toBe(onTick);

    await moduleRef.close();
    moduleRef = undefined;

    expect(callbacks).toEqual([onTick]);
  });

  // The installed cron is 4.4.0, as @nestjs/schedule pins it.
  it('records a lazy thenable that rejects as failed on the real cron 4, running it once', async () => {
    moduleRef = await Test.createTestingModule({ imports: [AppModule] }).compile();
    await moduleRef.init();
    let ran = 0;
    const handled: unknown[] = [];
    const lazy = {
      then(ok: (v: unknown) => unknown, fail: (e: unknown) => unknown) {
        ran += 1;
        return Promise.reject(new Error('lazy query failed')).then(ok, fail);
      },
      catch(fail: (e: unknown) => unknown) {
        return this.then((v) => v, fail);
      },
    };
    const job = CronJob.from({
      cronTime: '0 0 1 1 *',
      onTick: (() => lazy) as unknown as () => void,
      errorHandler: (error) => void handled.push(error),
    });
    moduleRef.get(SchedulerRegistry).addCronJob('lazy-cron4', job);

    await job.fireOnTick();
    await new Promise((resolve) => setTimeout(resolve, 60));

    expect(ran).toBe(1);
    expect(handled).toEqual([expect.objectContaining({ message: 'lazy query failed' })]);
    expect(await runs('lazy-cron4')).toEqual([
      expect.objectContaining({ status: 'failed', error: 'lazy query failed' }),
    ]);
  });
});
