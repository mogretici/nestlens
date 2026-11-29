import { Inject, Injectable, Logger, OnModuleInit, OnModuleDestroy } from '@nestjs/common';
import { CollectorService } from '../core/collector.service';
import { JobWatcherConfig, NestLensConfig, NESTLENS_CONFIG } from '../nestlens.config';
import { JobEntry } from '../types';
import { resolveWatcherConfig } from './watcher-config';
import { ReportsWatcherStatus, WatcherStatus, switchedOff, watcherDocs } from './watcher-status';
import { capturePayload } from './capture-payload';

/**
 * The Bull / BullMQ surface this watcher touches.
 *
 * Neither package is a declared dependency, so these describe the runtime
 * shape. Public methods accept `unknown` and narrow, so callers can pass a
 * real `Queue` or `QueueEvents` without a type conflict.
 */
interface BullJobLike {
  id?: string | number;
  name?: string;
  data?: unknown;
  attemptsMade?: number;
}

type EventListener = (...args: never[]) => void;

interface BullQueueLike {
  name?: string;
  /**
   * What the queue was built with. Every BullMQ major from 3 to 6 keeps the
   * `connection` and `prefix` it was given here, unchanged.
   */
  opts?: { connection?: unknown; prefix?: string };
  /** `keys.events` is the stream QueueEvents reads, in every major from 3 to 6. */
  keys?: { events?: string };
  /** BullMQ 3 to 5: the queue's Redis client. */
  client?: Promise<unknown>;
  /** BullMQ 6: the client moved here. */
  backend?: { client?: Promise<unknown> };
  on?: (event: string, listener: EventListener) => unknown;
  getJob?: (id: string) => Promise<BullJobLike | undefined | null>;
}

/** Bull v3 emits job events on the queue itself. */
type EmittingQueue = BullQueueLike & { on: (event: string, listener: EventListener) => unknown };

/** BullMQ reports events through QueueEvents and looks jobs up on the queue. */
type JobLookupQueue = BullQueueLike & {
  getJob: (id: string) => Promise<BullJobLike | undefined | null>;
};

interface BullQueueEventsLike {
  on(event: string, listener: (...args: never[]) => void): unknown;
  close?: () => Promise<unknown>;
  waitUntilReady?: () => Promise<unknown>;
}

function emitsEvents(value: unknown): value is EmittingQueue {
  return !!value && typeof value === 'object' && typeof (value as BullQueueLike).on === 'function';
}

function looksUpJobs(value: unknown): value is JobLookupQueue {
  return (
    !!value && typeof value === 'object' && typeof (value as BullQueueLike).getJob === 'function'
  );
}

function isQueueEvents(value: unknown): value is BullQueueEventsLike {
  return (
    !!value && typeof value === 'object' && typeof (value as BullQueueEventsLike).on === 'function'
  );
}

// Token for injecting Bull queues

@Injectable()
export class JobWatcher implements OnModuleInit, OnModuleDestroy, ReportsWatcherStatus {
  private readonly logger = new Logger(JobWatcher.name);
  private readonly config: JobWatcherConfig;
  /**
   * Jobs seen going active, so a completion can be given a duration — and a
   * name, when the job itself is gone by the time the event arrives.
   *
   * Bounded: an entry is added when a job goes active and removed when it
   * completes or fails, and a job that does neither — stalled, removed,
   * an event lost with a connection — would otherwise stay for the life of the
   * process.
   */
  private readonly jobTracking = new Map<string, { startedAt: number; name: string }>();
  private static readonly MAX_TRACKED_JOBS = 10_000;
  private readonly managedQueueEvents: BullQueueEventsLike[] = []; // QueueEvents created by setupBullMQQueue
  /** Each queue handed to `setupBullMQQueue()`, and how far its QueueEvents got. */
  private readonly bullmqQueues: ManagedQueue[] = [];
  /** Queues the application wired itself, with `setupQueue()` or `setupQueueWithEvents()`. */
  private wiredQueues = 0;
  /** Every listener installed, so `onModuleDestroy` can remove it. */
  private readonly listeners: {
    emitter: EmittingQueue;
    event: string;
    listener: (...args: never[]) => void;
  }[] = [];

  constructor(
    private readonly collector: CollectorService,
    @Inject(NESTLENS_CONFIG)
    private readonly nestlensConfig: NestLensConfig,
  ) {
    const watcherConfig = nestlensConfig.watchers?.job;
    this.config = resolveWatcherConfig(watcherConfig);
  }

  onModuleInit() {
    if (!this.config.enabled) {
      return;
    }

    this.logger.debug(
      'JobWatcher: To enable job tracking, call setupQueue() manually with your Bull/BullMQ queue instances.',
    );
  }

  /**
   * Recording while any queue is: one the application wired itself, or one
   * handed to `setupBullMQQueue()` whose QueueEvents has connected. A queue
   * handed over that is still connecting, or could not connect, is named in
   * the reason either way — with the error's code, never its address — so one
   * queue that records does not hide another that does not.
   */
  watcherStatus(): WatcherStatus {
    if (!this.config.enabled) return switchedOff(watcherDocs('watchers/job'));

    const docs = watcherDocs('watchers/job#register-queue-with-nestlens');
    const recorded =
      this.wiredQueues + this.bullmqQueues.filter((q) => q.state === 'recording').length;
    const notYet = this.bullmqQueues.filter((q) => q.state !== 'recording');
    const notYetSaid =
      notYet.length === 0
        ? ''
        : `${notYet.length} queue(s) handed to setupBullMQQueue() ${notYet.length === 1 ? 'is' : 'are'} not recorded: ` +
          notYet.map(describeQueue).join('; ') +
          '.';

    if (recorded > 0) {
      return {
        state: 'recording',
        reason: ['Recording the queues it was handed.', notYetSaid].filter(Boolean).join(' '),
        docs,
      };
    }

    if (notYet.length > 0) return { state: 'waiting', reason: notYetSaid, docs };

    return {
      state: 'waiting',
      reason:
        'No queue has been registered: setupQueue(), setupBullMQQueue() or setupQueueWithEvents() has not been called.',
      docs,
    };
  }

  /**
   * Setup interceptors on a Bull/BullMQ queue.
   * Call this manually for each queue you want to track.
   */
  setupQueue(queue: unknown, queueName?: string): void {
    // Off means off for the manual API too: it is injectable either way.
    if (!this.config.enabled) return;

    if (!emitsEvents(queue)) {
      this.logger.warn('Invalid queue instance provided');
      return;
    }

    const name = queueName || queue.name || 'unknown';

    this.listen(queue, 'waiting', (jobId: string) => this.handleJobWaiting(name, jobId, queue));
    this.listen(queue, 'active', (job: BullJobLike) => this.handleJobActive(name, job));
    this.listen(queue, 'completed', (job: BullJobLike, result: unknown) =>
      this.handleJobCompleted(name, job, result),
    );
    this.listen(queue, 'failed', (job: BullJobLike, error: Error) =>
      this.handleJobFailed(name, job, error),
    );
    this.listen(queue, 'delayed', (jobId: string) => this.handleJobDelayed(name, jobId, queue));

    this.wiredQueues += 1;
    this.logger.log(`Job interceptors installed for queue: ${name}`);
  }

  /**
   * Records a BullMQ queue, opening the `QueueEvents` it needs (simplified API).
   *
   * The `QueueEvents` is built from what the queue itself was built with —
   * `queue.opts.connection` and `queue.opts.prefix` — which every BullMQ major
   * from 3 to 6 keeps unchanged. It used to be built from
   * `(await queue.client).options` alone: BullMQ 6 moved the client behind
   * `queue.backend`, so that was `undefined` and the events were read from
   * localhost, database 0, prefix `bull`; and on 3 to 5 the prefix was never
   * passed. Either way a queue anywhere else recorded nothing while the watcher
   * said it was recording.
   *
   * It resolves once the `QueueEvents` is connected, and only from then is the
   * queue counted as recorded. A connection that fails is logged, closed and
   * reported by `watcherStatus()`.
   *
   * @param queue - The BullMQ Queue instance
   * @param queueName - Optional queue name (defaults to queue.name)
   */
  async setupBullMQQueue(queue: unknown, queueName?: string): Promise<void> {
    // Off means off for the manual API too: it is injectable either way.
    if (!this.config.enabled) return;

    if (!looksUpJobs(queue)) {
      this.logger.warn('Invalid BullMQ queue instance provided');
      return;
    }

    const name = queueName || queue.name || 'unknown';
    const managed: ManagedQueue = { name, state: 'connecting' };
    this.bullmqQueues.push(managed);

    try {
      const { QueueEvents } = require('bullmq') as {
        QueueEvents: new (name: string, opts: Record<string, unknown>) => BullQueueEventsLike;
      };

      const lastEventId = await within(this.lastEventIdOf(queue), START_ID_WAIT_MS);

      // The queue's own name, not the label: QueueEvents reads `<prefix>:<name>`.
      const queueEvents = new QueueEvents(queue.name ?? name, {
        connection: queue.opts?.connection,
        ...(queue.opts?.prefix === undefined ? {} : { prefix: queue.opts.prefix }),
        ...(lastEventId === undefined ? {} : { lastEventId }),
      });
      this.managedQueueEvents.push(queueEvents);

      // Without a listener an emitter throws its 'error' event; a connection
      // retrying is not the application's crash.
      queueEvents.on('error', (error: unknown) => {
        managed.code = describeFailure(error);
      });

      // Listening from now on, so nothing is missed once it connects.
      this.listenToQueueEvents(queue, queueEvents, name);

      // Never awaited: with ioredis's default retry strategy an unreachable
      // Redis is retried for ever, and this is awaited in onModuleInit.
      void Promise.resolve(queueEvents.waitUntilReady?.()).then(
        () => {
          managed.state = 'recording';
          managed.code = undefined;
        },
        (error: unknown) => {
          managed.state = 'failed';
          managed.code = describeFailure(error);
          this.logger.error(
            `setupBullMQQueue(): the QueueEvents for queue ${name} could not connect (${managed.code})`,
          );
          void this.closeManaged(queueEvents);
        },
      );
    } catch (error) {
      managed.state = 'failed';
      managed.code = describeFailure(error);
      this.logger.error(`Failed to setup BullMQ queue ${name} (${managed.code})`);
    }
  }

  /**
   * The newest event already in the queue's stream, to read on from.
   *
   * A QueueEvents left to itself starts at `$`, the end of the stream as it is
   * when its first blocking read reaches Redis — which is after
   * `waitUntilReady()` resolves, not at it. A job added in between was never
   * seen: measured on BullMQ 4, 5 and 6, a job added straight after setup lost
   * its `waiting` event, and on 6 every event of it. Reading on from the id
   * that is newest now loses nothing and replays nothing. Without a client to
   * ask, it is left to start at `$` as before.
   */
  private async lastEventIdOf(queue: BullQueueLike): Promise<string | undefined> {
    const stream = queue.keys?.events;
    if (!stream) return undefined;

    try {
      const client = (await (queue.backend?.client ?? queue.client)) as
        { xrevrange?: (...args: unknown[]) => Promise<[string, unknown][]> } | undefined;
      if (typeof client?.xrevrange !== 'function') return undefined;

      const [newest] = await client.xrevrange(stream, '+', '-', 'COUNT', 1);
      return newest?.[0] ?? '0-0';
    } catch (error) {
      this.logger.debug(`Could not read where the events of ${stream} end: ${error}`);
      return undefined;
    }
  }

  /** Closes one QueueEvents this watcher opened, and forgets it. */
  private async closeManaged(queueEvents: BullQueueEventsLike): Promise<void> {
    const index = this.managedQueueEvents.indexOf(queueEvents);
    if (index >= 0) this.managedQueueEvents.splice(index, 1);
    await this.closeQueueEventsWithin(queueEvents);
  }

  /**
   * `close()`, bounded. A QueueEvents that never connected does not finish
   * closing — BullMQ 6 disconnects it first, and that waits for a connection
   * that is not coming (measured: `close()` and `disconnect()` both still
   * pending after 3 s against an unreachable port) — and an application
   * shutting down must not wait on Redis either. Past the bound, the Redis
   * client underneath is disconnected directly, which stops ioredis's retries
   * so the process can exit: `backend.connection._client` on BullMQ 6,
   * `connection._client` on 3 to 5.
   */
  private async closeQueueEventsWithin(queueEvents: BullQueueEventsLike): Promise<void> {
    const closed = await within(
      Promise.resolve(queueEvents.close?.()).then(
        () => true,
        (error: unknown) => {
          this.logger.debug(`Failed to close QueueEvents (${describeFailure(error)})`);
          return true;
        },
      ),
      CLOSE_WAIT_MS,
    );
    if (closed) return;

    const holder = queueEvents as {
      backend?: { connection?: { _client?: { disconnect?: () => void } } };
      connection?: { _client?: { disconnect?: () => void } };
    };
    try {
      (holder.backend?.connection ?? holder.connection)?._client?.disconnect?.();
    } catch (error) {
      this.logger.debug(`Failed to disconnect QueueEvents (${describeFailure(error)})`);
    }
  }

  /**
   * Adds a listener and remembers it, so it can be taken off again.
   *
   * A queue belongs to the application and outlives this module. Listeners
   * left on it go on recording through a collector that is gone, and a process
   * that registers the same queue more than once — tests, `nest start --hmr`,
   * or simply calling `setupQueue` twice — records one entry per listener per
   * job.
   */
  private listen(
    emitter: EmittingQueue,
    event: string,
    listener: (...args: never[]) => void,
  ): void {
    this.listeners.push({ emitter, event, listener });
    emitter.on(event, listener);
  }

  /**
   * Takes every listener off and closes what `setupBullMQQueue` opened.
   *
   * `closeQueueEvents` used to be the caller's job — the documentation asked
   * for it to be called from their own `onModuleDestroy`, which is a step that
   * is easy not to know about and easy to forget. It still exists and is still
   * safe to call; it simply does not have to be.
   */
  async onModuleDestroy(): Promise<void> {
    for (const { emitter, event, listener } of this.listeners) {
      (emitter as { off?: (e: string, l: unknown) => void }).off?.(event, listener);
    }
    this.listeners.length = 0;
    this.bullmqQueues.length = 0;
    this.wiredQueues = 0;

    await this.closeQueueEvents();
  }

  /**
   * Close all QueueEvents instances created by setupBullMQQueue.
   * Called automatically when the module closes; safe to call yourself.
   */
  async closeQueueEvents(): Promise<void> {
    const opened = this.managedQueueEvents.splice(0);
    await Promise.all(opened.map((queueEvents) => this.closeQueueEventsWithin(queueEvents)));
  }

  /**
   * Setup interceptors on a BullMQ queue using QueueEvents.
   * Use this if you need to manage QueueEvents lifecycle yourself.
   *
   * @param queue - The BullMQ Queue instance (for fetching job data)
   * @param queueEvents - The BullMQ QueueEvents instance (for listening to events)
   * @param queueName - Optional queue name (defaults to queue.name)
   */
  setupQueueWithEvents(queue: unknown, queueEvents: unknown, queueName?: string): void {
    // Off means off for the manual API too: it is injectable either way.
    if (!this.config.enabled) return;

    if (this.listenToQueueEvents(queue, queueEvents, queueName)) this.wiredQueues += 1;
  }

  /** Listens to a BullMQ queue's events; answers whether it could. */
  private listenToQueueEvents(queue: unknown, queueEvents: unknown, queueName?: string): boolean {
    if (!looksUpJobs(queue)) {
      this.logger.warn('Invalid BullMQ queue instance provided');
      return false;
    }

    if (!isQueueEvents(queueEvents)) {
      this.logger.warn('Invalid BullMQ QueueEvents instance provided');
      return false;
    }

    const getJob = queue.getJob.bind(queue);

    const name = queueName || queue.name || 'unknown';

    // Track when jobs are added (BullMQ signature: { jobId: string })
    // Reuse existing handler - same signature
    this.listen(queueEvents as unknown as EmittingQueue, 'waiting', (args: { jobId: string }) => {
      this.handleJobWaiting(name, args.jobId, queue);
    });

    // Track when jobs start processing (BullMQ signature: { jobId: string })
    // Need to fetch job first, then call existing handler
    this.listen(
      queueEvents as unknown as EmittingQueue,
      'active',
      async (args: { jobId: string }) => {
        try {
          const job = await getJob(args.jobId);
          if (job) this.handleJobActive(name, job);
        } catch (error) {
          this.logger.debug(`Failed to track BullMQ active job: ${error}`);
        }
      },
    );

    // Track when jobs complete (BullMQ signature: { jobId: string, returnvalue: string })
    // Need to fetch job and parse returnvalue
    this.listen(
      queueEvents as unknown as EmittingQueue,
      'completed',
      async (args: { jobId: string; returnvalue: string }) => {
        try {
          const job = (await getJob(args.jobId)) ?? this.rememberedJob(args.jobId);
          if (!job) return;

          // Parse returnvalue (BullMQ sends it as JSON string)
          let result: unknown;
          try {
            result = args.returnvalue ? JSON.parse(args.returnvalue) : undefined;
          } catch {
            result = args.returnvalue;
          }

          this.handleJobCompleted(name, job, result);
        } catch (error) {
          this.logger.debug(`Failed to track BullMQ completed job: ${error}`);
        }
      },
    );

    // Track when jobs fail (BullMQ signature: { jobId: string, failedReason: string })
    // Need to fetch job and convert failedReason to Error
    this.listen(
      queueEvents as unknown as EmittingQueue,
      'failed',
      async (args: { jobId: string; failedReason: string }) => {
        try {
          const job = (await getJob(args.jobId)) ?? this.rememberedJob(args.jobId);
          if (!job) return;

          // Convert failedReason string to Error object for existing handler
          const error = new Error(args.failedReason || 'Unknown error');
          this.handleJobFailed(name, job, error);
        } catch (error) {
          this.logger.debug(`Failed to track BullMQ failed job: ${error}`);
        }
      },
    );

    // Track delayed jobs (BullMQ signature: { jobId: string, delay: number })
    // Reuse existing handler - same signature
    this.listen(queueEvents as unknown as EmittingQueue, 'delayed', (args: { jobId: string }) => {
      this.handleJobDelayed(name, args.jobId, queue);
    });

    this.logger.log(`BullMQ job interceptors installed for queue: ${name}`);
    return true;
  }

  /** Remembers a job that has started, dropping the oldest if too many are open. */
  private track(jobId: string, name: string): void {
    if (this.jobTracking.size >= JobWatcher.MAX_TRACKED_JOBS) {
      const oldest = this.jobTracking.keys().next();
      if (!oldest.done) this.jobTracking.delete(oldest.value);
    }

    this.jobTracking.set(jobId, { startedAt: Date.now(), name });
  }

  /** What was remembered about a job that has just ended, and forgets it. */
  private finish(jobId: string): { startedAt: number; name: string } | undefined {
    const tracked = this.jobTracking.get(jobId);
    this.jobTracking.delete(jobId);

    return tracked;
  }

  /**
   * A job BullMQ has already removed, as far as this watcher remembers it.
   *
   * `removeOnComplete` is the ordinary production setting, and with it the job
   * is gone before the `completed` event is handled — `getJob` answers with
   * nothing. The handler returned there, so nothing was ever recorded past
   * `active`: every job on the page sat unfinished forever, and the entry
   * remembering it was never removed either.
   */
  private rememberedJob(jobId: string): BullJobLike | undefined {
    const tracked = this.jobTracking.get(jobId);

    return tracked ? { id: jobId, name: tracked.name } : undefined;
  }

  private async handleJobWaiting(
    queueName: string,
    jobId: string,
    queue: BullQueueLike,
  ): Promise<void> {
    try {
      const job = await queue.getJob?.(jobId);
      if (!job) return;

      const payload: JobEntry['payload'] = {
        name: job.name || 'unknown',
        queue: queueName,
        data: this.captureData(job.data),
        status: 'waiting',
        attempts: job.attemptsMade ?? 0,
      };

      this.collector.collect('job', payload);
    } catch (error) {
      this.logger.debug(`Failed to track waiting job: ${error}`);
    }
  }

  private handleJobActive(queueName: string, job: BullJobLike): void {
    try {
      const jobId = String(job.id ?? job);
      this.track(jobId, job.name || 'unknown');

      const payload: JobEntry['payload'] = {
        name: job.name || 'unknown',
        queue: queueName,
        data: this.captureData(job.data),
        status: 'active',
        attempts: job.attemptsMade ?? 0,
      };

      this.collector.collect('job', payload);
    } catch (error) {
      this.logger.debug(`Failed to track active job: ${error}`);
    }
  }

  private handleJobCompleted(queueName: string, job: BullJobLike, result: unknown): void {
    try {
      const jobId = String(job.id ?? job);
      const tracked = this.finish(jobId);
      const duration = tracked ? Date.now() - tracked.startedAt : undefined;

      const payload: JobEntry['payload'] = {
        name: job.name || 'unknown',
        queue: queueName,
        data: this.captureData(job.data),
        status: 'completed',
        attempts: job.attemptsMade ?? 0,
        duration,
        result: this.captureData(result),
      };

      this.collector.collect('job', payload);
    } catch (error) {
      this.logger.debug(`Failed to track completed job: ${error}`);
    }
  }

  private handleJobFailed(queueName: string, job: BullJobLike, error: Error): void {
    try {
      const jobId = String(job.id ?? job);
      const tracked = this.finish(jobId);
      const duration = tracked ? Date.now() - tracked.startedAt : undefined;

      const payload: JobEntry['payload'] = {
        name: job.name || 'unknown',
        queue: queueName,
        data: this.captureData(job.data),
        status: 'failed',
        attempts: job.attemptsMade ?? 0,
        duration,
        error: error?.message || 'Unknown error',
      };

      this.collector.collect('job', payload);
    } catch (err) {
      this.logger.debug(`Failed to track failed job: ${err}`);
    }
  }

  private async handleJobDelayed(
    queueName: string,
    jobId: string,
    queue: BullQueueLike,
  ): Promise<void> {
    try {
      const job = await queue.getJob?.(jobId);
      if (!job) return;

      const payload: JobEntry['payload'] = {
        name: job.name || 'unknown',
        queue: queueName,
        data: this.captureData(job.data),
        status: 'delayed',
        attempts: job.attemptsMade ?? 0,
      };

      this.collector.collect('job', payload);
    } catch (error) {
      this.logger.debug(`Failed to track delayed job: ${error}`);
    }
  }

  private captureData(data: unknown): unknown {
    return capturePayload(data, 64 * 1024);
  }
}

/**
 * What went wrong, without the address: a Redis error can carry the host and
 * port, and a status is shown to whoever opens the dashboard.
 */
const describeFailure = (error: unknown): string => {
  if (error && typeof error === 'object') {
    const { code, name } = error as { code?: unknown; name?: unknown };
    if (typeof code === 'string' && code !== '') return code;
    if (typeof name === 'string' && name !== '') return name;
  }
  return 'unknown error';
};

/** How long `setupBullMQQueue()` waits to learn where the queue's events end. */
const START_ID_WAIT_MS = 1_000;

/** How long closing a QueueEvents may take before its client is disconnected. */
const CLOSE_WAIT_MS = 1_000;

interface ManagedQueue {
  name: string;
  state: 'connecting' | 'recording' | 'failed';
  /** The last connection error's code, while connecting or once failed. */
  code?: string;
}

const describeQueue = ({ name, state, code }: ManagedQueue): string =>
  state === 'failed'
    ? `${name} (could not connect: ${code ?? 'unknown error'})`
    : `${name} (still connecting to Redis${code ? `: ${code}` : ''})`;

/** `promise`'s value if it settles within `ms`, else `undefined`; never rejects. */
const within = <T>(promise: Promise<T | undefined>, ms: number): Promise<T | undefined> =>
  new Promise((resolve) => {
    const timer = setTimeout(() => resolve(undefined), ms);
    timer.unref?.();
    promise.then(
      (value) => {
        clearTimeout(timer);
        resolve(value);
      },
      () => {
        clearTimeout(timer);
        resolve(undefined);
      },
    );
  });
