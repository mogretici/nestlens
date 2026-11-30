import { ENTRY_TYPES } from '../config/entryTypes';
import type { JsonValue } from '../types';

/**
 * What an entry holds for one of its fields.
 *
 * A field can be absent for two reasons that read the same as an empty viewer:
 * the watcher's configuration kept it out — `watchers.graphql.captureResponse`
 * is off by default — or nothing was there to record, which is also what every
 * entry recorded before NestLens said which. Showing `{}` for either made a
 * switched-off option look like an empty response.
 */
export type RecordedField<T> =
  | { state: 'recorded'; value: T }
  | { state: 'not-captured'; option: string }
  | { state: 'not-recorded' };

/**
 * The option that kept `field` out of this payload, if one did.
 *
 * Read element by element: a payload is whatever storage handed back, and an
 * entry recorded before the list existed has none.
 */
export function notCapturedOption(payload: object, field: string): string | undefined {
  const listed: unknown = (payload as { notCaptured?: unknown }).notCaptured;
  if (!Array.isArray(listed)) return undefined;

  for (const item of listed) {
    if (typeof item !== 'object' || item === null) continue;
    const { field: name, option } = item as { field?: unknown; option?: unknown };
    if (name === field && typeof option === 'string' && option.length > 0) return option;
  }

  return undefined;
}

/**
 * `field` of `payload`: its value — `{}`, `null` and `''` included, which are
 * what was recorded — or why there is none.
 */
export function recordedField<P extends object, K extends keyof P & string>(
  payload: P,
  field: K,
): RecordedField<Exclude<P[K], undefined>> {
  const value = payload[field];
  if (value !== undefined) return { state: 'recorded', value: value as Exclude<P[K], undefined> };

  const option = notCapturedOption(payload, field);
  return option ? { state: 'not-captured', option } : { state: 'not-recorded' };
}

/** `watchers.httpClient.captureRequestBody` -> the watcher's name and the option's. */
export const describeOption = (path: string): { watcher: string; option: string } => {
  const [, key = '', ...rest] = path.split('.');
  const type = key === 'httpClient' ? 'http-client' : key;
  const config = (ENTRY_TYPES as Record<string, { displayName: string } | undefined>)[type];

  return { watcher: config?.displayName ?? key, option: rest.join('.') || path };
};

/** A recorded value, for a toolbar to copy; nothing for a field that holds none. */
export const recordedValue = (field: RecordedField<unknown> | undefined): JsonValue | undefined =>
  field?.state === 'recorded' ? (field.value as JsonValue) : undefined;
