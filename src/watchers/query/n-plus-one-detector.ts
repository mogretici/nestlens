import { Inject, Injectable, Optional } from '@nestjs/common';
import { N_PLUS_ONE_TAG } from '../../core/n-plus-one-tag';
import { InternalLogger } from '../../core/internal-logger';
import { TagService } from '../../core/tag.service';
import { NESTLENS_CONFIG, NestLensConfig, QueryNPlusOneConfig } from '../../nestlens.config';
import { NPlusOneFinding } from '../../types';
import { resolveWatcherConfig } from '../watcher-config';

/**
 * What a request, a microservice message or a WebSocket message ran as an
 * N+1, as the entry that closes its context records it — and the end of
 * following that context.
 */
export const nPlusOneOf = (
  detector: NPlusOneDetector | undefined,
  requestId: string,
): { nPlusOne?: NPlusOneFinding[] } => {
  const findings = detector?.finish(requestId) ?? [];
  return findings.length > 0 ? { nPlusOne: findings } : {};
};

/** Requests followed at once. A request past this drops the oldest one followed. */
export const MAX_TRACKED_REQUESTS = 1000;

/** Distinct statements followed in one request; the rest of a request's statements are not. */
export const MAX_PATTERNS_PER_REQUEST = 100;

/**
 * Statements and undecided runs held across every request. Each statement
 * holds a fingerprint of at most a kilobyte or so, and each run recorded
 * before its statement is decided holds a few bytes until it is.
 */
export const MAX_TRACKED_WEIGHT = 20_000;

/** How long a request that never finishes is followed, in milliseconds. */
export const TRACKED_REQUEST_MAX_AGE = 10 * 60 * 1000;

const DEFAULT_MIN_REPEATS = 5;
const DEFAULT_MIN_TOTAL_DURATION = 50;

/** A run of a statement recorded before its statement was found to be an N+1. */
interface Run {
  /** The entry's id, once it has been saved. */
  id?: number;
  /** Found to be an N+1 before it was saved: tag it when it is. */
  tag: boolean;
}

interface Pattern {
  count: number;
  duration: number;
  detected: boolean;
  /** Runs recorded before the decision, held to tag them when it comes. */
  undecided: Run[];
}

interface TrackedRequest {
  startedAt: number;
  patterns: Map<string, Pattern>;
  weight: number;
}

const finite = (value: unknown, fallback: number): number =>
  typeof value === 'number' && Number.isFinite(value) ? value : fallback;

/**
 * Finds the statements a request ran over and over, one per row of something
 * it had already read — an N+1.
 *
 * The rule is Sentry's: one statement, compared by its fingerprint, run at
 * least `minRepeats` times in one request, the runs taking at least
 * `minTotalDuration` milliseconds between them. Repeats run side by side are
 * counted as well as repeats run one after another: `Promise.all` over the
 * rows sends the database the same number of statements.
 *
 * Each query costs a map lookup or two. Every run of a statement found to be
 * an N+1 is tagged `N+1`: those recorded from then on when they are saved,
 * and those recorded before the decision as soon as it is made, which is why
 * a run is held until its statement is decided. The request's entry is told
 * which statements were found when it is recorded, through `finish`.
 *
 * What it holds is bounded — {@link MAX_TRACKED_REQUESTS} requests,
 * {@link MAX_PATTERNS_PER_REQUEST} statements each and
 * {@link MAX_TRACKED_WEIGHT} statements and undecided runs in all — and a
 * request that never finishes is let go after
 * {@link TRACKED_REQUEST_MAX_AGE}, or sooner when newer requests need the
 * room. A request let go loses its findings, never the application's memory.
 */
@Injectable()
export class NPlusOneDetector {
  private readonly logger = new InternalLogger(NPlusOneDetector.name);
  readonly enabled: boolean;
  private readonly minRepeats: number;
  private readonly minTotalDuration: number;
  private readonly requests = new Map<string, TrackedRequest>();
  private weight = 0;

  constructor(
    @Inject(NESTLENS_CONFIG) config: NestLensConfig,
    @Optional() private readonly tagService?: TagService,
  ) {
    const query = resolveWatcherConfig(config.watchers?.query);
    const options = resolveWatcherConfig<QueryNPlusOneConfig>(query.nPlusOne);

    this.enabled = query.enabled && options.enabled;
    this.minRepeats = Math.max(2, Math.floor(finite(options.minRepeats, DEFAULT_MIN_REPEATS)));
    this.minTotalDuration = Math.max(
      0,
      finite(options.minTotalDuration, DEFAULT_MIN_TOTAL_DURATION),
    );
  }

  /** Requests followed now. */
  get trackedRequests(): number {
    return this.requests.size;
  }

  /** Statements and undecided runs held now, across every request. */
  get retainedWeight(): number {
    return this.weight;
  }

  /**
   * Counts one run of a statement in a request.
   *
   * Returns what to call with the entry's id once it has been saved, or
   * `undefined` when the run is not being followed.
   */
  observe(
    requestId: string,
    fingerprint: string,
    duration: number,
  ): ((entryId: number) => void) | undefined {
    if (!this.enabled) return undefined;

    const request = this.track(requestId);
    let pattern = request.patterns.get(fingerprint);
    if (!pattern) {
      if (request.patterns.size >= MAX_PATTERNS_PER_REQUEST) return undefined;
      pattern = { count: 0, duration: 0, detected: false, undecided: [] };
      request.patterns.set(fingerprint, pattern);
      this.addWeight(request, 1);
    }

    pattern.count += 1;
    pattern.duration += Math.max(0, finite(duration, 0));

    const run: Run = { tag: pattern.detected };
    if (!pattern.detected) {
      if (pattern.count >= this.minRepeats && pattern.duration >= this.minTotalDuration) {
        pattern.detected = true;
        run.tag = true;
        this.decide(request, pattern);
      } else {
        pattern.undecided.push(run);
        this.addWeight(request, 1);
      }
    }

    return (entryId: number): void => {
      if (run.tag) this.tagEntry(entryId);
      else run.id = entryId;
    };
  }

  /**
   * What a finished request ran as an N+1, and the end of following it.
   *
   * A request is finished when its entry is recorded; a statement run after
   * that is counted for the request again, from nothing.
   */
  finish(requestId: string): NPlusOneFinding[] {
    const request = this.requests.get(requestId);
    if (!request) return [];

    this.forget(requestId, request);

    const findings: NPlusOneFinding[] = [];
    for (const [query, pattern] of request.patterns) {
      if (pattern.detected) {
        findings.push({ query, count: pattern.count, duration: pattern.duration });
      }
    }
    return findings;
  }

  /** Tags every run of a newly found N+1 recorded so far, now or once it is saved. */
  private decide(request: TrackedRequest, pattern: Pattern): void {
    for (const run of pattern.undecided) {
      if (run.id === undefined) run.tag = true;
      else this.tagEntry(run.id);
    }
    this.addWeight(request, -pattern.undecided.length);
    pattern.undecided = [];
  }

  /** Said once while tagging fails, rather than once per run of every N+1. */
  private tagFailing = false;

  private tagEntry(entryId: number): void {
    this.tagService?.addTags(entryId, [N_PLUS_ONE_TAG]).then(
      () => {
        this.tagFailing = false;
      },
      (error: unknown) => {
        if (this.tagFailing) return;
        this.tagFailing = true;
        this.logger.warn(`Could not tag a query as N+1: ${String(error)}`);
      },
    );
  }

  private track(requestId: string): TrackedRequest {
    const existing = this.requests.get(requestId);
    if (existing) return existing;

    const now = Date.now();
    this.evict(now);

    const request: TrackedRequest = { startedAt: now, patterns: new Map(), weight: 0 };
    this.requests.set(requestId, request);
    return request;
  }

  /**
   * Lets go of the requests followed longest: those past their age, and as
   * many more as it takes to make room. A map iterates in insertion order, so
   * the oldest is always first and each one let go costs one step.
   */
  private evict(now: number): void {
    for (const [requestId, request] of this.requests) {
      const tooOld = now - request.startedAt > TRACKED_REQUEST_MAX_AGE;
      const noRoom =
        this.requests.size >= MAX_TRACKED_REQUESTS || this.weight >= MAX_TRACKED_WEIGHT;
      if (!tooOld && !noRoom) return;
      this.forget(requestId, request);
    }
  }

  private addWeight(request: TrackedRequest, amount: number): void {
    request.weight += amount;
    this.weight += amount;
    if (amount > 0 && this.weight > MAX_TRACKED_WEIGHT) this.evictFor(request);
  }

  /** Over the bound inside one request: older requests go first, then this one's undecided runs. */
  private evictFor(current: TrackedRequest): void {
    for (const [requestId, request] of this.requests) {
      if (this.weight <= MAX_TRACKED_WEIGHT) return;
      if (request === current) continue;
      this.forget(requestId, request);
    }
    if (this.weight <= MAX_TRACKED_WEIGHT) return;
    for (const pattern of current.patterns.values()) {
      if (this.weight <= MAX_TRACKED_WEIGHT) return;
      const dropped = pattern.undecided.length;
      pattern.undecided = [];
      current.weight -= dropped;
      this.weight -= dropped;
    }
  }

  private forget(requestId: string, request: TrackedRequest): void {
    this.requests.delete(requestId);
    this.weight -= request.weight;
    request.weight = 0;
  }
}
