/**
 * A body captured off the wire: how much of it is held, and what is recorded.
 *
 * The channels hand a body over a chunk at a time and the call is as long as
 * it is — a streamed completion, a download — so what one call may hold has to
 * be bounded where the chunks arrive, not where the entry is built. These run
 * on every Node: the channels that feed them publish bodies only from Node 24.
 */
import { describe, it, expect } from 'vitest';
import { brotliCompressSync, deflateSync, gzipSync } from 'node:zlib';
import { structureOf } from '../../core/payload-structure';
import { BoundedBody, decodeBody } from '../../watchers/http-client-body';

const bodyOf = (limit: number, ...chunks: (string | Uint8Array)[]): BoundedBody => {
  const body = new BoundedBody(limit);
  for (const chunk of chunks) body.add(chunk);
  return body;
};

describe('BoundedBody', () => {
  it('keeps every byte within the limit', () => {
    const body = bodyOf(10, 'abc', new TextEncoder().encode('def'));

    expect(body.size).toBe(6);
    expect(body.bytes().toString()).toBe('abcdef');
  });

  it('holds nothing once past the limit, and goes on counting', () => {
    const body = bodyOf(4, 'abc', 'def', 'x'.repeat(1_000_000));

    expect(body.size).toBe(1_000_006);
    expect(body.bytes().length).toBe(0);
  });

  it('copies a chunk, so a reused buffer does not change what was kept', () => {
    const shared = Buffer.from('abc');
    const body = bodyOf(10, shared);
    shared.write('xyz');

    expect(body.bytes().toString()).toBe('abc');
  });
});

describe('decodeBody', () => {
  const json = JSON.stringify({ ok: true, items: [1, 2] });

  it('reads JSON into its fields', () => {
    expect(decodeBody(bodyOf(1024, json), { 'content-type': 'application/json' }, 1024)).toEqual({
      ok: true,
      items: [1, 2],
    });
  });

  it('reads a form into its fields', () => {
    expect(
      decodeBody(
        bodyOf(1024, 'a=1&b=2&b=3'),
        { 'content-type': 'application/x-www-form-urlencoded' },
        1024,
      ),
    ).toEqual({ a: '1', b: ['2', '3'] });
  });

  it('keeps other text as it came', () => {
    expect(decodeBody(bodyOf(1024, 'hello'), { 'content-type': 'text/plain' }, 1024)).toBe('hello');
  });

  it.each([
    ['gzip', gzipSync],
    ['deflate', deflateSync],
    ['br', brotliCompressSync],
  ] as const)('decompresses %s', (encoding, compress) => {
    const headers = { 'content-type': 'application/json', 'content-encoding': encoding };

    expect(decodeBody(bodyOf(1024, compress(Buffer.from(json))), headers, 1024)).toEqual({
      ok: true,
      items: [1, 2],
    });
  });

  it('records the size of a body that inflates past the limit', () => {
    const inflated = 'x'.repeat(100_000);
    const wire = gzipSync(Buffer.from(inflated));
    const headers = { 'content-type': 'text/plain', 'content-encoding': 'gzip' };

    expect(decodeBody(bodyOf(1024, wire), headers, 1024)).toEqual({
      _truncated: true,
      _size: wire.length,
    });
  });

  it('records the size of an encoding it cannot read', () => {
    const headers = { 'content-type': 'application/json', 'content-encoding': 'zstd' };

    expect(decodeBody(bodyOf(1024, 'abc'), headers, 1024)).toEqual({
      _truncated: true,
      _size: 3,
      _reason: 'encoding',
    });
  });

  it('records the size of a body over the limit, marked as its own structure', () => {
    const recorded = decodeBody(bodyOf(4, 'abcdef'), { 'content-type': 'text/plain' }, 4);

    expect(recorded).toEqual({ _truncated: true, _size: 6 });
    expect(structureOf(recorded as object)).toBeDefined();
  });

  it('records only the size with a limit of 0', () => {
    expect(decodeBody(bodyOf(0, 'abc'), { 'content-type': 'text/plain' }, 0)).toEqual({
      _truncated: true,
      _size: 3,
    });
  });

  it('records a binary body as its size', () => {
    expect(decodeBody(bodyOf(1024, Buffer.from([0, 159, 146, 150])), undefined, 1024)).toEqual({
      _truncated: true,
      _size: 4,
      _reason: 'binary',
    });
  });

  it('reads an untyped body as text when it is UTF-8', () => {
    expect(decodeBody(bodyOf(1024, json), undefined, 1024)).toEqual({ ok: true, items: [1, 2] });
  });

  it('records nothing for an empty body', () => {
    expect(decodeBody(bodyOf(1024), { 'content-type': 'text/plain' }, 1024)).toBeUndefined();
  });
});
