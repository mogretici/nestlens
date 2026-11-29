/**
 * Every line NestLens logs goes through `InternalLogger`.
 *
 * NestLens wraps the application's logger, so a line of its own logged
 * through a plain `new Logger()` reaches the log watcher and is recorded: the
 * Logs tab fills with NestLens talking about itself, and a storage failure is
 * logged, recorded and written to the storage that is failing. `InternalLogger`
 * is how the recorder tells those lines apart, so one `new Logger(` in a
 * shipped file is one source of them.
 */
import { describe, it, expect } from 'vitest';
import { readdirSync, readFileSync, statSync } from 'fs';
import { join, relative, resolve } from 'path';

const SRC = resolve(__dirname, '..');

/** Read, never logged through: the two `Logger`s that ask which logger is installed. */
const ALLOWED = new Set(['watchers/application-logger.ts']);

const shippedFiles = (dir: string): string[] =>
  readdirSync(dir).flatMap((name) => {
    const path = join(dir, name);
    if (statSync(path).isDirectory()) return name === '__tests__' ? [] : shippedFiles(path);

    return name.endsWith('.ts') && !name.endsWith('.d.ts') ? [path] : [];
  });

/** Code without comments, so a `new Logger()` written in a doc block is not a call. */
const code = (file: string): string =>
  readFileSync(file, 'utf8')
    .replace(/\/\*[\s\S]*?\*\//g, '')
    .replace(/(^|[^:])\/\/.*$/gm, '$1')
    .replace(/(['"`])(?:\\.|(?!\1).)*\1/g, '""');

describe('NestLens logs through InternalLogger', () => {
  const files = shippedFiles(SRC);

  it('reads the shipped sources', () => {
    // An empty set would pass the check below.
    expect(files.length).toBeGreaterThan(50);
    expect(files.some((file) => code(file).includes('new InternalLogger('))).toBe(true);
  });

  it('constructs no plain Logger anywhere else', () => {
    const plain = files
      .map((file) => relative(SRC, file))
      .filter((file) => !ALLOWED.has(file))
      .filter((file) => /\bnew Logger\s*\(/.test(code(join(SRC, file))));

    expect(plain).toEqual([]);
  });
});
