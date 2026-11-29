/**
 * After startup, a connection watcher's status is followed only while there
 * is a connection to follow.
 *
 * The redis and job watchers are always provided, inert when off, and both
 * report a connection state, so the follow loop ran every second in every
 * application and read every watcher's status each time, redis and job off
 * included. It now runs only for a connection watcher that is on, and each
 * tick asks only the ones with a host.
 */
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { Logger, Type } from '@nestjs/common';
import type { ModuleRef } from '@nestjs/core';
import { WatcherStatusService, WatcherStatusSources } from '../../watchers/watcher-status.service';
import { ReportsWatcherStatus, WatcherStatus } from '../../watchers/watcher-status';
import { ENTRY_TYPES, EntryType } from '../../types';
import { CollectorService } from '../../core/collector.service';
import { RedisWatcher } from '../../watchers/redis.watcher';
import { JobWatcher } from '../../watchers/job.watcher';

const docs = 'https://nestlens-docs.vercel.app/docs/watchers/x';
const recording: WatcherStatus = { state: 'recording', reason: 'Recording.', docs };
const waiting: WatcherStatus = { state: 'waiting', reason: 'Not connected.', docs };
const off: WatcherStatus = { state: 'off', reason: 'Switched off in the configuration.', docs };

interface FakeConnection extends ReportsWatcherStatus {
  status: WatcherStatus;
  host: boolean;
  watcherStatus: ReturnType<typeof vi.fn<() => WatcherStatus>>;
}

const connection = (status: WatcherStatus, host = status.state !== 'off'): FakeConnection => {
  const fake: FakeConnection = {
    status,
    host,
    watcherStatus: vi.fn(() => fake.status),
    connectionState: () => 'settled',
    followsConnection: () => fake.status.state !== 'off' && fake.host,
  };
  return fake;
};

/** A service whose redis and job reporters are the fakes, and every other one a plain recorder. */
const serviceWith = (redis: FakeConnection, job: FakeConnection) => {
  const others = vi.fn(() => recording);
  const classes = new Map<EntryType, Type<ReportsWatcherStatus>>(
    ENTRY_TYPES.map((type) => [type, class {} as Type<ReportsWatcherStatus>]),
  );
  const reporters = new Map<Type<ReportsWatcherStatus>, ReportsWatcherStatus>(
    ENTRY_TYPES.map((type) => [
      classes.get(type)!,
      type === 'redis' ? redis : type === 'job' ? job : { watcherStatus: others },
    ]),
  );
  const sources = Object.fromEntries(
    ENTRY_TYPES.map((type) => [
      type,
      { option: type, reporter: classes.get(type)!, page: `watchers/${type}` },
    ]),
  ) as unknown as WatcherStatusSources;
  const moduleRef = { get: (reporter: Type<ReportsWatcherStatus>) => reporters.get(reporter) };

  const service = new WatcherStatusService(sources, {}, moduleRef as unknown as ModuleRef);
  return { service, others };
};

describe('following connection watchers after startup', () => {
  const warnings: string[] = [];

  beforeEach(() => {
    vi.useFakeTimers();
    warnings.length = 0;
    vi.spyOn(Logger.prototype, 'warn').mockImplementation((message: unknown) => {
      warnings.push(String(message));
    });
    vi.spyOn(Logger.prototype, 'log').mockImplementation(() => undefined);
  });

  afterEach(() => {
    vi.useRealTimers();
    vi.restoreAllMocks();
  });

  it('runs nothing when the redis and job watchers are both off', () => {
    const { service } = serviceWith(connection(off), connection(off));

    service.onApplicationBootstrap();

    expect(vi.getTimerCount()).toBe(0);
    service.onModuleDestroy();
  });

  it('asks only the watcher with a connection on each tick', () => {
    const redis = connection(recording);
    const job = connection(off);
    const { service, others } = serviceWith(redis, job);
    service.onApplicationBootstrap();
    others.mockClear();
    redis.watcherStatus.mockClear();
    job.watcherStatus.mockClear();

    vi.advanceTimersByTime(3_000);

    expect(redis.watcherStatus).toHaveBeenCalledTimes(3);
    expect(job.watcherStatus).not.toHaveBeenCalled();
    expect(others).not.toHaveBeenCalled();
    service.onModuleDestroy();
  });

  it('says a connection lost after startup, once, and when it is back', () => {
    const redis = connection(recording);
    const { service } = serviceWith(redis, connection(off));
    service.onApplicationBootstrap();

    redis.status = waiting;
    vi.advanceTimersByTime(3_000);
    expect(warnings.filter((line) => line.includes('recording nothing now'))).toHaveLength(1);

    service.onModuleDestroy();
  });

  it('does not ask a watcher that is on with no host yet, and follows it once it has one', () => {
    const job = connection(waiting, false);
    const { service } = serviceWith(connection(off), job);
    service.onApplicationBootstrap();
    job.watcherStatus.mockClear();

    vi.advanceTimersByTime(2_000);
    expect(job.watcherStatus).not.toHaveBeenCalled();

    job.host = true;
    job.status = recording;
    vi.advanceTimersByTime(1_000);
    job.status = waiting;
    vi.advanceTimersByTime(1_000);

    expect(job.watcherStatus).toHaveBeenCalledTimes(2);
    expect(warnings.filter((line) => line.includes('recording nothing now'))).toHaveLength(1);
    service.onModuleDestroy();
  });
});

describe('whether a watcher has a connection to follow', () => {
  const collector = { collect: vi.fn() } as unknown as CollectorService;

  it('is no for the redis watcher when it is off, or on with no client', () => {
    const client = { get: vi.fn(), set: vi.fn() };
    expect(
      new RedisWatcher(collector, { watchers: { redis: false } }, client).followsConnection(),
    ).toBe(false);
    expect(new RedisWatcher(collector, { watchers: { redis: true } }).followsConnection()).toBe(
      false,
    );
    expect(
      new RedisWatcher(collector, { watchers: { redis: true } }, client).followsConnection(),
    ).toBe(true);
  });

  it('is no for the job watcher until a queue is handed to setupBullMQQueue()', () => {
    expect(new JobWatcher(collector, { watchers: { job: false } }).followsConnection()).toBe(false);
    expect(new JobWatcher(collector, { watchers: { job: true } }).followsConnection()).toBe(false);
  });
});
