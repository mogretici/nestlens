import type { NotCaptured } from '../types';

/** A payload field one option decides. */
export interface CaptureSwitch<F extends string> {
  readonly field: F;
  /** The option as written in `NestLensModule.forRoot`: `watchers.graphql.captureResponse`. */
  readonly option: string;
  /** Whether the option is on. */
  readonly on: boolean;
  /**
   * Whether this entry has the field at all: a failed handler has no answer,
   * an event handler gives none. Default: true.
   */
  readonly applies?: boolean;
}

/** An option and whether it is on, to name with the field it decides. */
export type CaptureOption = Pick<CaptureSwitch<string>, 'option' | 'on'>;

/**
 * The fields these options kept out of an entry, to spread into its payload.
 *
 * Empty when every one is on, so an entry recorded with the defaults carries
 * no key it did not carry before.
 */
export const notCaptured = <F extends string>(
  ...switches: readonly CaptureSwitch<F>[]
): { notCaptured?: NotCaptured<F>[] } => {
  const omitted = switches
    .filter((entry) => !entry.on && entry.applies !== false)
    .map(({ field, option }) => ({ field, option }));

  return omitted.length > 0 ? { notCaptured: omitted } : {};
};

/**
 * A copy of a list `notCaptured` decided once, for one entry.
 *
 * A watcher whose options cannot change decides the list at startup; each
 * entry still gets its own, so nothing that changes one entry — a filter, a
 * storage of the application's, a collector with masking off — reaches
 * another. Nothing is allocated when the list is empty.
 */
export const copyOf = <F extends string>(kept: {
  notCaptured?: NotCaptured<F>[];
}): { notCaptured?: NotCaptured<F>[] } =>
  kept.notCaptured ? { notCaptured: kept.notCaptured.map((item) => ({ ...item })) } : {};
