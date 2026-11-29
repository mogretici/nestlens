/**
 * What a failed query's entry says about the error, and what it leaves out.
 *
 * The `error` field held the whole message. Prisma's
 * `PrismaClientValidationError` prints the call it rejected after its first
 * line, argument values included, so a rejected `user.create()` put the
 * user's password in the entry; and a message is free text of any length.
 * The entry now has one line, at most 500 characters: the first for SQL
 * drivers, and for Prisma the last — its first is the `Invalid ... invocation`
 * header — with the error's code before it.
 *
 * Following AAA (Arrange-Act-Assert).
 */
import { describe, it, expect, vi } from 'vitest';
import type { Mocked } from 'vitest';
import { CollectorService } from '../../../core/collector.service';
import { QueryWatcher } from '../../../watchers/query/query.watcher';
import type { QueryEntry } from '../../../types';

const errorOf = (source: string, error: unknown): string | undefined => {
  const collector = { collect: vi.fn() } as unknown as Mocked<CollectorService>;
  const watcher = new QueryWatcher(collector, {} as never, { watchers: { query: true } } as never);
  (watcher as unknown as { handleQuery: (data: object) => void }).handleQuery({
    query: 'User.create',
    duration: 3,
    source,
    success: false,
    error,
  });
  return (collector.collect.mock.calls[0][1] as QueryEntry['payload']).error;
};

/** The shape Prisma's validation error has: no code, the call after line one. */
const validationError = Object.assign(
  new Error(
    [
      '',
      'Invalid `prisma.user.create()` invocation:',
      '',
      '{',
      '  data: {',
      '    email: "alice@example.com",',
      '    password: "hunter2-correct-horse",',
      '+   name: String',
      '  }',
      '}',
      '',
      'Argument `name` is missing.',
    ].join('\n'),
  ),
  { name: 'PrismaClientValidationError' },
);

describe('a failed query’s error', () => {
  it('is the last line of a Prisma validation error, the one that says what failed', () => {
    const error = errorOf('prisma', validationError);

    expect(error).toBe('Argument `name` is missing.');
    expect(error).not.toContain('hunter2');
  });

  it('leads with the code of a Prisma error that has one', () => {
    const known = Object.assign(new Error('Unique constraint failed on the fields: (`email`)'), {
      code: 'P2002',
    });

    expect(errorOf('prisma', known)).toBe(
      'P2002: Unique constraint failed on the fields: (`email`)',
    );
  });

  it('is cut at 500 characters', () => {
    const error = errorOf('typeorm', new Error(`syntax error near ${'x'.repeat(2_000)}`));

    expect(error).toHaveLength(500 + '… (truncated)'.length);
    expect(error?.endsWith('… (truncated)')).toBe(true);
  });

  it('says the query failed when the driver gave no message', () => {
    expect(errorOf('typeorm', undefined)).toBe('The query failed');
  });

  it('is cut between characters, never inside one', () => {
    const error = errorOf('typeorm', new Error(`${'x'.repeat(499)}😀😀 and more`)) as string;

    expect(error).toBe(`${'x'.repeat(499)}😀… (truncated)`);
    expect(error).not.toMatch(
      /[\uD800-\uDBFF](?![\uDC00-\uDFFF])|(?<![\uD800-\uDBFF])[\uDC00-\uDFFF]/,
    );
  });
});
