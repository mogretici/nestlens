/**
 * The decision: which repeated statements in one request are an N+1.
 *
 * The rule is Sentry's: one statement, by fingerprint, run at least
 * `minRepeats` times within one request, taking at least `minTotalDuration`
 * milliseconds between them. Every run of it is tagged, the ones recorded
 * before the decision as well as after, and the request is told what was
 * found. What it holds is bounded, so requests that never finish cannot grow
 * it.
 */
import { afterEach, describe, it, expect, vi } from 'vitest';
import {
  MAX_PATTERNS_PER_REQUEST,
  MAX_TRACKED_REQUESTS,
  MAX_TRACKED_WEIGHT,
  NPlusOneDetector,
  TRACKED_REQUEST_MAX_AGE,
} from '../../../watchers/query/n-plus-one-detector';
import { NestLensConfig, QueryNPlusOneConfig } from '../../../nestlens.config';
import { TagService } from '../../../core/tag.service';
import { Logger } from '@nestjs/common';

const tagService = () => {
  const tagged: number[] = [];
  const service = {
    addTags: vi.fn(async (id: number, tags: string[]) => {
      if (tags.includes('N+1')) tagged.push(id);
    }),
  };
  return { service: service as unknown as TagService, tagged, addTags: service.addTags };
};

const detector = (
  nPlusOne?: boolean | QueryNPlusOneConfig,
  query: boolean | undefined = undefined,
) => {
  const tags = tagService();
  const config: NestLensConfig = {
    watchers: { query: query === false ? false : nPlusOne === undefined ? true : { nPlusOne } },
  };
  return { detector: new NPlusOneDetector(config, tags.service), ...tags };
};

/** Runs one statement `times` times in a request and saves each entry with the next id. */
const run = (
  subject: NPlusOneDetector,
  requestId: string,
  fingerprint: string,
  times: number,
  duration: number,
  ids: { next: number },
): number[] => {
  const saved: number[] = [];
  for (let i = 0; i < times; i += 1) {
    const onSaved = subject.observe(requestId, fingerprint, duration);
    const id = ids.next++;
    onSaved?.(id);
    saved.push(id);
  }
  return saved;
};

afterEach(() => {
  vi.useRealTimers();
});

describe('NPlusOneDetector', () => {
  it('finds a statement repeated five times taking 50 ms in all, by default', () => {
    const { detector: subject, tagged } = detector();
    const ids = { next: 1 };

    const saved = run(subject, 'r1', 'select * from product where id = ?', 5, 10, ids);

    expect(tagged.sort((a, b) => a - b)).toEqual(saved);
    expect(subject.finish('r1')).toEqual([
      { query: 'select * from product where id = ?', count: 5, duration: 50 },
    ]);
  });

  it('does not find four repeats, however long they take', () => {
    const { detector: subject, tagged } = detector();

    run(subject, 'r1', 'select ?', 4, 100, { next: 1 });

    expect(tagged).toEqual([]);
    expect(subject.finish('r1')).toEqual([]);
  });

  it('does not find repeats that took less than the total duration', () => {
    const { detector: subject, tagged } = detector();

    run(subject, 'r1', 'select ?', 20, 2, { next: 1 });

    expect(tagged).toEqual([]);
    expect(subject.finish('r1')).toEqual([]);
  });

  it('takes its thresholds from watchers.query.nPlusOne', () => {
    const { detector: subject, tagged } = detector({ minRepeats: 3, minTotalDuration: 0 });

    run(subject, 'r1', 'select ?', 3, 0, { next: 1 });

    expect(tagged).toEqual([1, 2, 3]);
  });

  it('tags the runs recorded before the decision once they are saved, and those after as they are', () => {
    const { detector: subject, tagged } = detector({ minRepeats: 3, minTotalDuration: 0 });

    const first = subject.observe('r1', 'q', 0);
    const second = subject.observe('r1', 'q', 0);
    first?.(1);
    expect(tagged).toEqual([]);

    const third = subject.observe('r1', 'q', 0);
    expect(tagged).toEqual([1]);

    third?.(3);
    second?.(2);
    const fourth = subject.observe('r1', 'q', 0);
    fourth?.(4);

    expect(tagged).toEqual([1, 3, 2, 4]);
    expect(subject.finish('r1')).toEqual([{ query: 'q', count: 4, duration: 0 }]);
  });

  it('keeps requests apart when their queries interleave', () => {
    const { detector: subject, tagged } = detector({ minRepeats: 5, minTotalDuration: 0 });
    const ids = { next: 1 };
    const a: number[] = [];
    const b: number[] = [];

    for (let i = 0; i < 4; i += 1) {
      a.push(...run(subject, 'a', 'q', 1, 1, ids));
      b.push(...run(subject, 'b', 'q', 1, 1, ids));
    }
    expect(tagged).toEqual([]);

    a.push(...run(subject, 'a', 'q', 1, 1, ids));

    expect(tagged.sort((x, y) => x - y)).toEqual(a);
    expect(subject.finish('b')).toEqual([]);
    expect(subject.finish('a')).toEqual([{ query: 'q', count: 5, duration: 5 }]);
  });

  it('counts each statement on its own', () => {
    const { detector: subject } = detector({ minRepeats: 3, minTotalDuration: 0 });
    const ids = { next: 1 };

    run(subject, 'r1', 'select a', 2, 0, ids);
    run(subject, 'r1', 'select b', 2, 0, ids);

    expect(subject.finish('r1')).toEqual([]);
  });

  it('forgets a request once it has finished', () => {
    const { detector: subject } = detector({ minRepeats: 2, minTotalDuration: 0 });

    run(subject, 'r1', 'q', 1, 0, { next: 1 });
    expect(subject.trackedRequests).toBe(1);

    subject.finish('r1');
    expect(subject.trackedRequests).toBe(0);
    expect(subject.retainedWeight).toBe(0);
  });

  it('does nothing when the detection or the query watcher is switched off', () => {
    for (const [nPlusOne, query] of [
      [false, undefined],
      [{ enabled: false }, undefined],
      [undefined, false],
    ] as const) {
      const { detector: subject, tagged } = detector(nPlusOne, query);

      expect(subject.enabled).toBe(false);
      expect(subject.observe('r1', 'q', 100)).toBeUndefined();
      expect(tagged).toEqual([]);
      expect(subject.finish('r1')).toEqual([]);
    }
  });

  it('never reads fewer than two runs as a repeat', () => {
    const { detector: subject, tagged } = detector({ minRepeats: 1, minTotalDuration: 0 });

    run(subject, 'r1', 'q', 1, 0, { next: 1 });

    expect(tagged).toEqual([]);
  });

  it('survives a tag service that fails, and says so once', async () => {
    const warn = vi.spyOn(Logger.prototype, 'warn').mockImplementation(() => undefined);
    const { detector: subject, addTags } = detector({ minRepeats: 2, minTotalDuration: 0 });
    addTags.mockRejectedValue(new Error('storage down'));

    expect(() => run(subject, 'r1', 'q', 3, 0, { next: 1 })).not.toThrow();
    await new Promise((resolve) => setImmediate(resolve));

    expect(warn).toHaveBeenCalledTimes(1);
    expect(warn).toHaveBeenCalledWith('Could not tag a query as N+1: Error: storage down');
    warn.mockRestore();
  });

  describe('what it holds', () => {
    it('tracks at most MAX_TRACKED_REQUESTS requests, dropping the oldest', () => {
      const { detector: subject } = detector({ minRepeats: 2, minTotalDuration: 0 });

      for (let i = 0; i < MAX_TRACKED_REQUESTS + 50; i += 1) {
        subject.observe(`r${i}`, 'q', 0);
      }

      expect(subject.trackedRequests).toBe(MAX_TRACKED_REQUESTS);
      // The oldest went; a second run of its statement starts a new count.
      subject.observe('r0', 'q', 0);
      expect(subject.finish('r0')).toEqual([]);
    });

    it('tracks at most MAX_PATTERNS_PER_REQUEST statements in one request', () => {
      const { detector: subject } = detector({ minRepeats: 2, minTotalDuration: 0 });

      for (let i = 0; i < MAX_PATTERNS_PER_REQUEST + 10; i += 1) {
        subject.observe('r1', `select ${i}`, 0);
      }
      expect(subject.observe('r1', `select ${MAX_PATTERNS_PER_REQUEST + 5}`, 0)).toBeUndefined();
      expect(subject.retainedWeight).toBeLessThanOrEqual(2 * MAX_PATTERNS_PER_REQUEST);
    });

    it('holds no more than MAX_TRACKED_WEIGHT statements and runs across all requests', () => {
      const { detector: subject } = detector({ minRepeats: 1000, minTotalDuration: 0 });

      for (let request = 0; request < MAX_TRACKED_REQUESTS; request += 1) {
        for (let pattern = 0; pattern < 20; pattern += 1) {
          subject.observe(`r${request}`, `select ${pattern}`, 0);
          subject.observe(`r${request}`, `select ${pattern}`, 0);
        }
      }

      expect(subject.retainedWeight).toBeLessThanOrEqual(MAX_TRACKED_WEIGHT);
      expect(subject.trackedRequests).toBeLessThan(MAX_TRACKED_REQUESTS);
    });

    it('drops a request that never finished once it is older than TRACKED_REQUEST_MAX_AGE', () => {
      vi.useFakeTimers();
      const { detector: subject } = detector({ minRepeats: 2, minTotalDuration: 0 });

      subject.observe('stuck', 'q', 0);
      vi.advanceTimersByTime(TRACKED_REQUEST_MAX_AGE + 1);
      subject.observe('fresh', 'q', 0);

      expect(subject.trackedRequests).toBe(1);
      subject.observe('stuck', 'q', 0);
      expect(subject.finish('stuck')).toEqual([]);
    });
  });
});
