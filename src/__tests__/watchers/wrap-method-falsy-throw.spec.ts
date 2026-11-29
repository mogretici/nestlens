/**
 * A method that throws nothing at all still failed.
 *
 * JavaScript lets a function throw `undefined`, `null`, `0`, `''` or `false`,
 * and a promise reject with them. The wrapper reported the thrown value as
 * the outcome's `error`, and every watcher reads a failure as an `error` that
 * is there — so a call that threw `undefined` was recorded as a success. The
 * caller still gets exactly what was thrown.
 */
import { describe, it, expect } from 'vitest';
import { MethodOutcome, wrapMethodPreservingShape } from '../../watchers/wrap-method';

const FALSY = [undefined, null, 0, '', false] as const;

describe('wrapMethodPreservingShape, given a falsy throw', () => {
  it.each(FALSY)('reports %o thrown synchronously as a failure', (value) => {
    const outcomes: MethodOutcome[] = [];
    const wrapped = wrapMethodPreservingShape(
      () => {
        throw value;
      },
      (outcome) => outcomes.push(outcome),
    );

    let caught: unknown = 'nothing';
    try {
      wrapped();
    } catch (thrown) {
      caught = thrown;
    }

    expect(caught).toBe(value);
    expect(outcomes).toHaveLength(1);
    expect(outcomes[0].error).toBeInstanceOf(Error);
    expect((outcomes[0].error as Error).name).toMatch(/^NonErrorThrow/);
  });

  it.each(FALSY)('reports a promise rejected with %o as a failure', async (value) => {
    const outcomes: MethodOutcome[] = [];
    const wrapped = wrapMethodPreservingShape(
      () => Promise.reject(value),
      (outcome) => outcomes.push(outcome),
    );

    const reason = await (wrapped() as Promise<unknown>).then(
      () => 'resolved',
      (thrown: unknown) => thrown,
    );

    expect(reason).toBe(value);
    expect(outcomes[0]?.error).toBeInstanceOf(Error);
  });

  it('reports an Error as itself', () => {
    const outcomes: MethodOutcome[] = [];
    const failure = new Error('boom');
    const wrapped = wrapMethodPreservingShape(
      () => {
        throw failure;
      },
      (outcome) => outcomes.push(outcome),
    );

    expect(() => wrapped()).toThrow(failure);
    expect(outcomes[0].error).toBe(failure);
  });
});
