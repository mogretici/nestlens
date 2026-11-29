import type { PayloadShape } from './entry-payload-shapes';

/**
 * Objects a watcher builds inside a container, with the shape they have.
 *
 * `ENTRY_PAYLOAD_SHAPES` says which top-level keys are NestLens's. Some of
 * what NestLens writes sits one level down, in a container that otherwise holds
 * the application's data — a failed request's `responseBody: { error, name }`,
 * a payload too large to record replaced by `{ _truncated, _size }` — and a
 * container is matched by name, so a `name` term hid which exception failed
 * the request and a `size` term hid how much was dropped.
 *
 * Marked by identity at the one place each is built, as `markSanitized` marks
 * what the GraphQL watcher cleaned: a key the application chose cannot pick up
 * the mark by being spelled `_size`. A `WeakMap` holds no strong reference, so a
 * mark lives exactly as long as the object.
 */
const structures = new WeakMap<object, PayloadShape>();

/** Records that `value` is NestLens's own structure, shaped as `shape`. Returns it. */
export function markStructure<T extends object>(value: T, shape: PayloadShape): T {
  structures.set(value, shape);
  return value;
}

/** The shape `markStructure` recorded for this exact object, if any. */
export function structureOf(value: object): PayloadShape | undefined {
  return structures.get(value);
}

/** What `capturePayload` and the HTTP client watcher record instead of a value they dropped. */
export const OMITTED_VALUE: PayloadShape = {
  _truncated: 'owned',
  _size: 'owned',
  _reason: 'owned',
};
