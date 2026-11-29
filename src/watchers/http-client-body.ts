import { brotliDecompressSync, gunzipSync, inflateSync } from 'node:zlib';
import { markStructure, OMITTED_VALUE } from '../core/payload-structure';

/** A header map as the HTTP client watcher records it, names lower-cased. */
export type HeaderMap = Record<string, string | string[]>;

/**
 * The bytes of a body as they went by, never more than `limit` of them.
 *
 * A channel hands a body over a chunk at a time, and a streamed completion or
 * a download is as long as it is. Past the limit the chunks already kept are
 * dropped and only the count goes on, so what one call can hold is bounded by
 * `maxBodySize` however much it moves.
 */
export class BoundedBody {
  private chunks: Buffer[] = [];
  private total = 0;

  constructor(private readonly limit: number) {}

  add(chunk: Uint8Array | string): void {
    const length = typeof chunk === 'string' ? Buffer.byteLength(chunk) : chunk.byteLength;
    this.total += length;

    if (this.total > this.limit) {
      this.chunks = [];
      return;
    }

    // Copied: a chunk can be a view of a buffer its owner reuses.
    this.chunks.push(Buffer.from(chunk));
  }

  /** Bytes seen, whether or not they were kept. */
  get size(): number {
    return this.total;
  }

  /** What was kept; the whole body when `size` is within the limit. */
  bytes(): Buffer {
    return Buffer.concat(this.chunks);
  }
}

const omitted = (value: Record<string, unknown>): unknown => markStructure(value, OMITTED_VALUE);

const headerValue = (headers: HeaderMap | undefined, name: string): string | undefined => {
  const value = headers?.[name];
  return Array.isArray(value) ? value.join(', ') : value;
};

const decompress = (bytes: Buffer, encoding: string, limit: number): Buffer | undefined => {
  // A body within the limit on the wire can still inflate past it.
  const options = { maxOutputLength: Math.max(limit, 1) };
  switch (encoding) {
    case 'gzip':
    case 'x-gzip':
      return gunzipSync(bytes, options);
    case 'deflate':
      return inflateSync(bytes, options);
    case 'br':
      return brotliDecompressSync(bytes, options);
    default:
      return undefined;
  }
};

// `text/` only as the type; the rest anywhere, e.g. `application/vnd.api+json`.
const TEXT_TYPES =
  /(?:^text\/)|(?:[/+](?:json|xml|javascript|graphql)\b)|x-www-form-urlencoded|event-stream/i;
const strictUtf8 = new TextDecoder('utf-8', { fatal: true });

/** The text of a body, or `undefined` when it is not text. */
const asText = (bytes: Buffer, contentType: string | undefined): string | undefined => {
  if (contentType && TEXT_TYPES.test(contentType)) return bytes.toString('utf8');
  if (contentType) return undefined;

  // Nothing says what it is: text if it reads as UTF-8 and holds no NUL.
  try {
    const text = strictUtf8.decode(bytes);
    return text.includes('\u0000') ? undefined : text;
  } catch {
    return undefined;
  }
};

/**
 * A body that arrived as text, as the masker can read it.
 *
 * Masking works on field names, and a string has none: axios hands its
 * response interceptor the request body already serialised, so
 * `{"password":"…"}` reached storage as it was sent, the watcher's own
 * `sensitiveRequestParams` and the collector's terms both passing over it. A
 * JSON object or array, or a form, is read into its fields here; any other
 * text is kept as it came.
 */
export const readTextBody = (text: string, contentType: string | undefined): unknown => {
  if (contentType && /x-www-form-urlencoded/i.test(contentType)) {
    const fields: Record<string, string | string[]> = {};
    for (const [key, value] of new URLSearchParams(text)) {
      const existing = fields[key];
      fields[key] =
        existing === undefined
          ? value
          : [...(Array.isArray(existing) ? existing : [existing]), value];
    }
    return fields;
  }

  const trimmed = text.trimStart();
  if (trimmed.startsWith('{') || trimmed.startsWith('[')) {
    try {
      const parsed: unknown = JSON.parse(text);
      if (parsed !== null && typeof parsed === 'object') return parsed;
    } catch {
      // Not JSON after all: recorded as the text it is.
    }
  }

  return text;
};

/**
 * What to record for a body captured off the wire.
 *
 * Within `limit` it is decoded — decompressed, read as text, read into fields
 * where it is JSON or a form — for the watcher to mask. Over it, or not text,
 * it is recorded as its size, which is what a reader needs to know that it was
 * there.
 */
export const decodeBody = (
  body: BoundedBody,
  headers: HeaderMap | undefined,
  limit: number,
): unknown => {
  if (body.size === 0) return undefined;
  if (body.size > limit) return omitted({ _truncated: true, _size: body.size });

  let bytes = body.bytes();
  const encoding = headerValue(headers, 'content-encoding')?.trim().toLowerCase();

  if (encoding && encoding !== 'identity') {
    try {
      const decoded = decompress(bytes, encoding, limit);
      if (!decoded) return omitted({ _truncated: true, _size: body.size, _reason: 'encoding' });
      bytes = decoded;
    } catch {
      // Over the limit once inflated, or not what its header says it is.
      return omitted({ _truncated: true, _size: body.size });
    }
  }

  const contentType = headerValue(headers, 'content-type');
  const text = asText(bytes, contentType);
  if (text === undefined)
    return omitted({ _truncated: true, _size: bytes.length, _reason: 'binary' });

  return readTextBody(text, contentType);
};
