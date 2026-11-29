import { ENTRY_TYPES, EntryType } from '../../types';

/**
 * A count for every entry type, each 0, for a backend to add to.
 *
 * Each backend counted only the types it held, so a type with nothing stored
 * — every request pruned, a `failures-only` preset that keeps no ordinary
 * request — was missing from `byType` rather than 0: measured on a staging
 * server whose `/api/stats` had no `request` key. `byType` is typed as having
 * every key, and a reader of `byType.request` got `undefined`.
 */
export const countsOfEveryType = (): Record<EntryType, number> =>
  Object.fromEntries(ENTRY_TYPES.map((type) => [type, 0])) as Record<EntryType, number>;
