import { Inject, Injectable, OnModuleInit, OnModuleDestroy } from '@nestjs/common';
import { CollectorService } from '../core/collector.service';
import { JobWatcherConfig, NestLensConfig, NESTLENS_CONFIG } from '../nestlens.config';
import { JobEntry } from '../types';
import { resolveWatcherConfig } from './watcher-config';
import { ReportsWatcherStatus, WatcherStatus, switchedOff, watcherDocs } from './watcher-status';
import { capturePayload } from './capture-payload';
import { InternalLogger } from '../core/internal-logger';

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
  private readonly logger = new InternalLogger(JobWatcher.name);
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
  /** The connection each managed QueueEvents was built from, as the caller passed it. */
  private readonly callerConnections = new Map<BullQueueEventsLike, unknown>();
  /** Set when the module closes: a QueueEvents still to be opened is not. */
  private closed = false;
  /** Redis targets that have let a start-id read go unanswered for the whole bound. */
  private readonly unanswering = new Set<string>();
  /** Counts `closeQueueEvents()` calls, so a QueueEvents still to be opened is not. */
  private closeGeneration = 0;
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
  /** Only a queue handed to `setupBullMQQueue()` has a connection whose state can change. */
  followsConnection(): boolean {
    return this.config.enabled === true && this.bullmqQueues.length > 0;
  }

  connectionState(): 'settling' | 'settled' {
    return this.bullmqQueues.some((q) => q.state === 'connecting' && q.code === undefined)
      ? 'settling'
      : 'settled';
  }

  watcherStatus(): WatcherStatus {
    if (!this.config.enabled) return switchedOff(watcherDocs('watchers/job'));

    const docs = watcherDocs('watchers/job#register-queue-with-nestlens');
    // A queue still making its first connection, with no error seen, is not a
    // fault: it is counted with the recorded ones. Only one whose connection
    // has failed, or is failing, holds the watcher at `waiting`.
    const failing = this.bullmqQueues.filter((q) => q.state === 'failed' || q.code !== undefined);
    const connecting = this.bullmqQueues.filter(
      (q) => q.state === 'connecting' && q.code === undefined,
    );
    const recorded =
      this.wiredQueues +
      this.bullmqQueues.filter((q) => q.state === 'recording').length +
      connecting.length;
    const notes = [
      connecting.length > 0
        ? `Connecting to Redis: ${connecting.map((q) => q.name).join(', ')}.`
        : '',
      failing.length > 0
        ? `${failing.length} queue(s) handed to setupBullMQQueue() ${failing.length === 1 ? 'is' : 'are'} not recorded: ` +
          failing.map(describeQueue).join('; ') +
          '.'
        : '',
    ].filter(Boolean);

    if (recorded > 0) {
      return {
        state: 'recording',
        reason: ['Recording the queues it was handed.', ...notes].join(' '),
        docs,
      };
    }

    if (failing.length > 0) return { state: 'waiting', reason: notes.join(' '), docs };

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
   * It never waits on Redis for long: it resolves once the `QueueEvents` is
   * opened and listened to, after at most one second spent learning where the
   * queue's event stream ends — or, if Redis has not answered by then, at
   * once, with the `QueueEvents` opened when it does. Queues on the same Redis
   * share that second: once one has gone unanswered, the next does not wait
   * again until Redis answers. Set several up together with
   * `await Promise.all(queues.map((q) => jobWatcher.setupBullMQQueue(q)))`.
   * The queue counts as recorded once its `QueueEvents` has connected; until
   * then, or when a connection fails, `watcherStatus()` says so.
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
    // Read now, before anything is awaited: closing — the module, or the
    // caller's own closeQueueEvents() — at any point from here on means this
    // QueueEvents is not to be opened.
    const generation = this.closeGeneration;

    try {
      const { QueueEvents } = require('bullmq') as {
        QueueEvents: new (name: string, opts: Record<string, unknown>) => BullQueueEventsLike;
      };

      // Asked now, on the queue's own client: a job the application adds after
      // this returns is sent on that client after this read, so reading on from
      // its answer misses nothing, however late the answer comes.
      const startRead = this.lastEventIdOf(queue);
      // One wait per Redis: once a Redis has let one queue's read go
      // unanswered for the whole bound, the next queue on it does not wait
      // again until it answers — three queues set up one after another on a
      // Redis that is down cost a second, not three.
      const target = redisTargetOf(queue.opts?.connection);
      const start = await within(startRead, this.unanswering.has(target) ? 0 : START_ID_WAIT_MS);
      if (start === TIMED_OUT) {
        this.unanswering.add(target);
        // Settled either way, the Redis has answered: the next queue waits again.
        const answered = (): void => void this.unanswering.delete(target);
        void startRead.then(answered, answered);
      }

      const open = (lastEventId: string | undefined): void => {
        if (this.closed || this.closeGeneration !== generation) {
          const index = this.bullmqQueues.indexOf(managed);
          if (index >= 0) this.bullmqQueues.splice(index, 1);
          return;
        }
        this.openQueueEvents(QueueEvents, queue, name, managed, lastEventId);
      };

      if (start !== TIMED_OUT) {
        open(start);
        return;
      }

      // Redis has not answered within the bound: return, and open the
      // QueueEvents from the answer when it comes, rather than from `$` now.
      // A healthy Redis answers in milliseconds, so no answer in a second is
      // a connection that is failing, and is reported as one until it opens.
      managed.code = NO_ANSWER;
      void startRead.then(open, () => open(undefined));
    } catch (error) {
      managed.state = 'failed';
      managed.code = describeFailure(error);
      this.logger.error(`Failed to setup BullMQ queue ${name} (${managed.code})`);
    }
  }

  /** Opens and follows the QueueEvents of a queue handed to `setupBullMQQueue()`. */
  private openQueueEvents(
    QueueEvents: new (name: string, opts: Record<string, unknown>) => BullQueueEventsLike,
    queue: JobLookupQueue,
    name: string,
    managed: ManagedQueue,
    lastEventId: string | undefined,
  ): void {
    try {
      // The queue's own name, not the label: QueueEvents reads `<prefix>:<name>`.
      const queueEvents = new QueueEvents(queue.name ?? name, {
        connection: queue.opts?.connection,
        ...(queue.opts?.prefix === undefined ? {} : { prefix: queue.opts.prefix }),
        ...(lastEventId === undefined ? {} : { lastEventId }),
      });
      this.managedQueueEvents.push(queueEvents);
      this.callerConnections.set(queueEvents, queue.opts?.connection);

      // Without a listener an emitter throws its 'error' event; a connection
      // retrying is not the application's crash. One line per new code.
      let logged: string | undefined;
      queueEvents.on('error', (error: unknown) => {
        managed.code = describeFailure(error);
        if (managed.code === logged) return;
        logged = managed.code;
        this.logger.warn(
          `The QueueEvents for queue ${name} cannot reach Redis (${managed.code}); it keeps retrying.`,
        );
      });

      // Connected again after a blip: the queue is recorded again, and a later
      // failure is logged again. QueueEvents itself forwards errors but not
      // `ready`; its connection emits it on every connect — `backend` on
      // BullMQ 6, `connection` (a RedisConnection) on 3 to 5.
      const connection =
        (queueEvents as { backend?: ConnectionEvents; connection?: ConnectionEvents }).backend ??
        (queueEvents as { connection?: ConnectionEvents }).connection;
      connection?.on?.('ready', () => {
        managed.state = 'recording';
        managed.code = undefined;
        logged = undefined;
      });

      // Listening from now on, so nothing is missed once it connects.
      this.listenToQueueEvents(queue, queueEvents, name);

      // Never awaited: with ioredis's default retry strategy an unreachable
      // Redis is retried for ever, and setup is awaited in onModuleInit.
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
    const callerConnection = this.callerConnections.get(queueEvents);
    this.callerConnections.delete(queueEvents);
    if (closed === true) return;

    const holder = queueEvents as {
      backend?: { connection?: { _client?: { disconnect?: () => void } } };
      connection?: { _client?: { disconnect?: () => void } };
    };
    try {
      const client = (holder.backend?.connection ?? holder.connection)?._client;
      // QueueEvents duplicates a client the application passed as the
      // connection; were it ever the application's own, disconnecting it
      // would cut the application's Redis, so it is left alone.
      if (client !== undefined && client !== callerConnection) client.disconnect?.();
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
    this.closed = true;
    this.bullmqQueues.length = 0;
    this.wiredQueues = 0;

    await this.closeQueueEvents();
  }

  /**
   * Close all QueueEvents instances created by setupBullMQQueue.
   * Called automatically when the module closes; safe to call yourself.
   */
  async closeQueueEvents(): Promise<void> {
    this.closeGeneration += 1;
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

/** What BullMQ's backend (6) or RedisConnection (3 to 5) emits. */
interface ConnectionEvents {
  on?: (event: string, listener: () => void) => unknown;
}

interface ManagedQueue {
  name: string;
  state: 'connecting' | 'recording' | 'failed';
  /** The last connection error's code, while connecting or once failed. */
  code?: string;
}

const describeQueue = ({ name, state, code }: ManagedQueue): string =>
  state === 'failed'
    ? `${name} (could not connect: ${code ?? 'unknown error'})`
    : `${name} (cannot reach Redis: ${code ?? 'unknown error'}; retrying)`;

const TIMED_OUT = Symbol('timed out');

/** Said of a queue whose Redis has not answered within `START_ID_WAIT_MS`. */
const NO_ANSWER = 'no answer from Redis within 1 s';

/** `promise`'s value if it settles within `ms`, `TIMED_OUT` if not; never rejects. */
const within = <T>(promise: Promise<T>, ms: number): Promise<T | undefined | typeof TIMED_OUT> =>
  new Promise((resolve) => {
    const timer = setTimeout(() => resolve(TIMED_OUT), ms);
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

/**
 * Which Redis a queue's connection reaches, as a key: the URL, or the host,
 * port and database — of the options, or of an ioredis client's options.
 */
const redisTargetOf = (connection: unknown): string => {
  const holder = (connection ?? {}) as Record<string, unknown> & { options?: unknown };
  const options = (
    typeof holder.options === 'object' && holder.options !== null ? holder.options : holder
  ) as Record<string, unknown>;
  if (typeof options.url === 'string') return options.url;
  const host = typeof options.host === 'string' ? options.host : 'localhost';
  const port =
    typeof options.port === 'number' || typeof options.port === 'string' ? options.port : 6379;
  const db = typeof options.db === 'number' ? options.db : 0;
  return `${host}:${port}/${db}`;
};
