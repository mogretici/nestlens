import { createTermMatcher } from '../core/term-matcher';
import { resolveSensitiveParams } from '../core/data-masker.service';
import { DEFAULT_MASK_REPLACEMENT, maskReplacementOf } from '../core/mask-replacement';
import { recordsQueryParameters } from '../core/query-parameters';
import { mayQuoteErrorValues, redactErrorValues } from './query/error-values';
import type { NestLensConfig } from '../nestlens.config';

/**
 * Describes whatever was thrown, without assuming it was an `Error`.
 *
 * JavaScript lets you throw anything, and applications do:
 *
 * ```text
 * throw 'not found'          // a string
 * throw { code: 'E_LIMIT' }  // a bare object
 * throw null                 // a rejected promise with no reason
 * ```
 *
 * NestJS hands all of those to an exception filter and an interceptor's error
 * handler as-is. Reading `.status`, `.message` or `.name` off them is fine for
 * the first two and fatal for the last: `null.status` throws a `TypeError`
 * inside an RxJS error handler, where nothing is left to catch it, and the
 * process goes down.
 *
 * That is the worst thing a monitoring tool can do — the application was
 * handling its own failure correctly, and NestLens turned it into a crash.
 * Measured before this existed: `throw null` from a controller killed the
 * process, and the request never got a response.
 */
export interface ThrownValue {
  /** Constructor name, or a description of what was thrown instead. */
  name: string;
  /** The message if there was one, otherwise the value rendered readably. */
  message: string;
  /** An HTTP status carried by the value, when it carries one. */
  status?: number;
  /** The stack, when the value had one. */
  stack?: string;
}

/** Whether the value can carry properties at all. */
const canCarryProperties = (value: unknown): value is Record<string, unknown> =>
  (typeof value === 'object' && value !== null) || typeof value === 'function';

/** Renders a non-object throw in a way that says what it was. */
function describeValue(value: unknown): string {
  if (value === null) return 'null';
  if (value === undefined) return 'undefined';
  if (typeof value === 'string') return value;
  if (typeof value === 'symbol') return value.toString();

  try {
    return String(value);
  } catch {
    // A symbol-keyed `toString` that throws, a Proxy that refuses — the point
    // is to describe the failure, not to add one.
    return `[unrenderable ${typeof value}]`;
  }
}

/**
 * How a thrown object's own keys are masked before it is rendered: by the body
 * and query terms, with the replacement every other masked value gets.
 *
 * The rendering goes into `message`, a field NestLens owns, which a term masks
 * only by its exact name; nothing else would ever match the keys inside it.
 * So `throw { password }` and an exception's `{ cause: { password } }` stored
 * the password.
 */
export interface ThrownMasking {
  readonly matches: (fieldName: string) => boolean;
  readonly replacement: string;
  /**
   * Where query parameters are not recorded, the rendering with the values a
   * driver's error in it quotes taken out — before it is cut to 500
   * characters. The collector reads the same formats, but after the cut: a
   * `Key (email)=(ada@example.com) already exists.` the cut split had lost
   * the text that marks its value, and was stored with the value's start.
   */
  readonly unquote?: (rendered: string) => string;
}

let defaultMasking: ThrownMasking | undefined;

/** The built-in terms, for a caller that has no configuration to read. */
const builtInMasking = (): ThrownMasking =>
  (defaultMasking ??= {
    matches: createTermMatcher(resolveSensitiveParams()),
    replacement: DEFAULT_MASK_REPLACEMENT,
  });

const maskingByConfig = new WeakMap<object, ThrownMasking>();

/** The masking a configuration asks for, built once per configuration. */
export const thrownMaskingFor = (config: NestLensConfig | undefined): ThrownMasking => {
  if (!config) return builtInMasking();

  const known = maskingByConfig.get(config);
  if (known) return known;

  const replacement = maskReplacementOf(config.security?.dataMasking?.maskReplacement);
  const masking: ThrownMasking = {
    matches: createTermMatcher(
      resolveSensitiveParams(config.security?.dataMasking?.sensitiveParams),
    ),
    replacement,
    ...(recordsQueryParameters(config)
      ? {}
      : {
          unquote: (rendered: string): string =>
            mayQuoteErrorValues(rendered) ? redactErrorValues(rendered, replacement) : rendered,
        }),
  };
  maskingByConfig.set(config, masking);
  return masking;
};

/** A copy of a thrown value's JSON form with every key a term covers masked, at any depth. */
const maskKeys = (value: unknown, masking: ThrownMasking, seen: Set<object>): unknown => {
  if (value === null || typeof value !== 'object' || seen.has(value)) return value;
  // Called on a value's JSON form, which is plain data throughout.
  const prototype = Object.getPrototypeOf(value) as object | null;
  const plain = Array.isArray(value) || prototype === Object.prototype || prototype === null;
  if (!plain) return value;

  seen.add(value);
  try {
    if (Array.isArray(value)) return value.map((item) => maskKeys(item, masking, seen));

    const masked: Record<string, unknown> = {};
    for (const [key, entry] of Object.entries(value)) {
      masked[key] = masking.matches(key) ? masking.replacement : maskKeys(entry, masking, seen);
    }
    return masked;
  } finally {
    seen.delete(value);
  }
};

/** A bare object rendered as its contents rather than as `[object Object]`. */
function describeObject(value: Record<string, unknown>, masking: ThrownMasking): string {
  try {
    // Serialised first, then masked: a class instance, and whatever a
    // `toJSON` returns, render as plain data, which is what masking walks.
    // Walking the value itself passed a class instance through untouched.
    const serialised = JSON.stringify(value);
    if (serialised === undefined) return describeValue(value);

    const masked = JSON.stringify(maskKeys(JSON.parse(serialised), masking, new Set()));
    if (masked && masked !== '{}') {
      const json = masking.unquote?.(masked) ?? masked;
      return json.length > 500 ? `${json.slice(0, 500)}…` : json;
    }
  } catch {
    // Cyclic, a bigint, or a `toJSON` that throws. Fall back to what `String`
    // makes of it, which carries none of its contents.
  }

  return describeValue(value);
}

/**
 * An error's own name, or its class's when it never set one.
 *
 * `RpcException` and `WsException` leave `name` at `Error.prototype`'s, as
 * does any `class OutOfStock extends Error {}` — so every one of them was
 * recorded as `Error`, and grouped with every other.
 */
const errorName = (error: Error): string => {
  if (error.name && error.name !== 'Error') return error.name;

  const className = error.constructor?.name;
  return className && className !== 'Object' ? className : 'Error';
};

export function describeThrown(
  value: unknown,
  masking: ThrownMasking = builtInMasking(),
): ThrownValue {
  if (value instanceof Error) {
    return {
      name: errorName(value),
      message: value.message || '',
      status: readStatus(value),
      stack: value.stack,
    };
  }

  if (canCarryProperties(value)) {
    // An object that is not an `Error` but looks like one — an HttpException
    // from another copy of `@nestjs/common`, a plain `{ message, status }`.
    const name = typeof value.name === 'string' ? value.name : value.constructor?.name;
    // `String({})` is `[object Object]`, which tells the reader nothing about
    // what the application threw. The shape is the only clue there is.
    const message =
      typeof value.message === 'string' ? value.message : describeObject(value, masking);

    return {
      name: name && name !== 'Object' ? name : 'UnknownError',
      message,
      status: readStatus(value),
      stack: typeof value.stack === 'string' ? value.stack : undefined,
    };
  }

  return {
    // Named after what it is, so the dashboard can group these and the reader
    // can see at a glance that the application threw a value rather than an
    // error.
    name: value === null || value === undefined ? 'NonErrorThrow' : `NonErrorThrow:${typeof value}`,
    message: describeValue(value),
  };
}

/** An HTTP status carried on the value, if it is a plausible one. */
function readStatus(value: Record<string, unknown> | Error): number | undefined {
  const candidate = (value as Record<string, unknown>).status;

  if (typeof candidate === 'number' && candidate >= 100 && candidate <= 599) {
    return candidate;
  }

  // `HttpException` exposes it through a method rather than a field.
  const getStatus = (value as { getStatus?: unknown }).getStatus;
  if (typeof getStatus === 'function') {
    try {
      const status = (getStatus as () => unknown).call(value);
      if (typeof status === 'number' && status >= 100 && status <= 599) {
        return status;
      }
    } catch {
      // A `getStatus` that throws tells us nothing; fall through.
    }
  }

  return undefined;
}
