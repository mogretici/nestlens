/**
 * The code the documentation asks a reader to paste compiles.
 *
 * The GraphQL page's Manual Wiring section registered Mercurius hooks with
 * `fastify.graphql.addHook(name, hook)` in a loop. Mercurius types `addHook`
 * as one overload per literal hook name, so a `string` name matches none of
 * them, and the snippet failed with TS2769 against the installed types. In
 * 0.21.1 the configuration examples had drifted the same way twice: a
 * webhook's `url: process.env.SLACK_WEBHOOK_URL` is `string | undefined`
 * where a `string` is required, and a filter read `body.password` off a body
 * typed `unknown`.
 *
 * Each TypeScript block of the sections below is compiled, strict, against the
 * repository's own dependencies, with `nestlens` resolving to `src/`. What the
 * page says comes from the reader's application — the Nest application, the
 * schema, a Fastify instance with Mercurius registered, its own services — is
 * declared for it in {@link READER_SUPPLIES}. A block that is a configuration
 * fragment, starting with a key (`watchers: { … }`), is compiled inside
 * `NestLensModule.forRoot({ … })`.
 *
 * A block that is deliberately partial — one line out of a larger object, a
 * shape written as a payload rather than code — says so with
 * {@link SKIP_MARKER} on the line above its fence.
 */
import { describe, it, expect, beforeAll } from 'vitest';
import { readFileSync } from 'fs';
import { join, resolve } from 'path';
import * as ts from 'typescript';

const ROOT = resolve(__dirname, '..', '..', '..');

/** `[page, heading]` of each section whose snippets are compiled; no heading is the whole page. */
const SECTIONS: readonly (readonly [string, string?])[] = [
  ['watchers/graphql.md', '### Manual Wiring'],
  // pino's hooks and winston's transport, typed without either library,
  // handed to nestjs-pino's and nest-winston's own option types.
  ['watchers/log.md', '## Keep Your Own Logger'],
  ['configuration/alerting.md'],
  ['security/production-usage.md'],
  ['advanced/performance.md', '## The production stance, in one setting'],
  ['advanced/performance.md', '## Sampling'],
  ['security/data-masking.md'],
  ['watchers/query.md'],
  ['faq.md'],
];

/**
 * The line above a fence that leaves its block out: an MDX comment, as
 * Docusaurus compiles every page as MDX, which refuses an HTML comment.
 */
const SKIP_MARKER = '{/* snippet: skip */}';

/**
 * What the pages take from the reader's application, global so that a
 * snippet importing the same name from its package shadows it. A snippet is
 * compiled as a module of its own, so two of them may declare the same name.
 */
const READER_SUPPLIES = `
import type { INestApplication } from '@nestjs/common';
import type { FastifyInstance } from 'fastify';
import 'mercurius';

declare global {
  const app: INestApplication;
  const typeDefs: string;
  const resolvers: { Query: Record<string, () => unknown> };
  const fastify: FastifyInstance;

  // What the pages use from NestLens and Nest without importing it. NestLens is
  // named by its source, @/index, which is what nestlens resolves to here.
  const NestLensModule: typeof import('@/index').NestLensModule;
  const CollectorService: typeof import('@/index').CollectorService;
  type CollectorService = import('@/index').CollectorService;
  const TagService: typeof import('@/index').TagService;
  type TagService = import('@/index').TagService;
  const STORAGE: typeof import('@/index').STORAGE;
  type StorageInterface = import('@/index').StorageInterface;
  type Entry = import('@/index').Entry;
  const Module: typeof import('@nestjs/common').Module;
  const Injectable: typeof import('@nestjs/common').Injectable;
  const Inject: typeof import('@nestjs/common').Inject;
  const Controller: typeof import('@nestjs/common').Controller;
  const UseGuards: typeof import('@nestjs/common').UseGuards;
  const Get: typeof import('@nestjs/common').Get;
  const Post: typeof import('@nestjs/common').Post;
  const Body: typeof import('@nestjs/common').Body;
  const Param: typeof import('@nestjs/common').Param;
  const Query: typeof import('@nestjs/common').Query;

  // Instances a page calls into, as the application would hold them.
  const collector: import('@/index').CollectorService;
  const storage: import('@/index').StorageInterface;
  const lazyModuleLoader: import('@nestjs/core').LazyModuleLoader;

  // The application's own services, stubbed.
  const isAdmin: (req: import('express').Request) => boolean;
  class AdminGuard implements import('@nestjs/common').CanActivate {
    canActivate(): boolean;
  }
  const authService: {
    authenticate(req: import('express').Request): Promise<import('@/index').AuthUser | undefined>;
    verifyAdminToken(
      token: string,
    ): Promise<{ id: string; email: string; roles: string[] } | undefined>;
  };
  const auditLog: { create(record: Record<string, unknown>): Promise<void> };
  const securityLog: { create(record: Record<string, unknown>): Promise<void> };
  const logger: {
    log(...args: unknown[]): void;
    warn(...args: unknown[]): void;
    error(...args: unknown[]): void;
  };
}

export {};
`;

/** The reader's root module, which a \`main.ts\` snippet imports. */
const READER_MODULES = { 'app.module.ts': 'export class AppModule {}\n' };

interface Snippet {
  /** `docs/docs/<page>:<line>` of the opening fence. */
  readonly where: string;
  readonly code: string;
  /** Lines added above the block's first line, to map a diagnostic back to the page. */
  readonly offset: number;
  /** The page line of the block's first line of code. */
  readonly firstLine: number;
}

/** A block that begins with a configuration key rather than a statement. */
const FRAGMENT = /^\s*(?:\/\/[^\n]*\n\s*)*[A-Za-z_$][\w$]*\s*:/;

/**
 * The TypeScript blocks between a heading and the next heading of its level or
 * higher, or of the whole page, each without the indentation of its fence.
 */
const snippetsIn = (text: string, page: string, heading?: string): Snippet[] => {
  const all = text.split('\n');
  // A heading is a heading outside a fence only: a bash `# comment` inside
  // one would otherwise end the section and quietly drop the blocks after it.
  const outsideFences = (() => {
    let fenced = false;
    return all.map((line) => {
      const outside = !fenced;
      if (/^\s*```/.test(line)) fenced = !fenced;
      return outside && !/^\s*```/.test(line);
    });
  })();
  let startLine = 1;
  let lines = all;
  if (heading) {
    const at = all.findIndex((line, index) => outsideFences[index] && line === heading);
    if (at < 0) return [];
    const level = heading.split(' ')[0].length;
    const ends = new RegExp(`^#{1,${level}} `);
    const next = all.findIndex(
      (line, index) => index > at && outsideFences[index] && ends.test(line),
    );
    startLine = at + 1;
    lines = next < 0 ? all : all.slice(0, next);
  }

  const snippets: Snippet[] = [];
  let inFence:
    { line: number; indent: string; code: string[]; ts: boolean; skip: boolean } | undefined;

  for (let index = startLine - 1; index < lines.length; index += 1) {
    const line = lines[index];
    if (inFence) {
      if (/^\s*```\s*$/.test(line)) {
        if (inFence.ts && !inFence.skip) {
          const { indent } = inFence;
          const code = inFence.code
            .map((l) => (l.startsWith(indent) ? l.slice(indent.length) : l))
            .join('\n');
          const fragment = FRAGMENT.test(code) && !/^\s*(?:import|export)\b/m.test(code);
          snippets.push({
            where: `docs/docs/${page}:${inFence.line}`,
            code: fragment ? `NestLensModule.forRoot({\n${code}\n});` : code,
            offset: fragment ? 1 : 0,
            firstLine: inFence.line + 1,
          });
        }
        inFence = undefined;
      } else {
        inFence.code.push(line);
      }
      continue;
    }

    const fence = /^(\s*)```(\S*)/.exec(line);
    if (!fence) continue;
    let above = index - 1;
    while (above >= 0 && lines[above].trim() === '') above -= 1;
    inFence = {
      line: index + 1,
      indent: fence[1],
      code: [],
      ts: fence[2] === 'typescript' || fence[2] === 'ts',
      skip: above >= 0 && lines[above].trim() === SKIP_MARKER,
    };
  }

  return snippets;
};

const snippetsOf = (page: string, heading?: string): Snippet[] =>
  snippetsIn(readFileSync(join(ROOT, 'docs', 'docs', page), 'utf8'), page, heading);

/**
 * Every snippet as a file of its own in one program, so the library's sources
 * and the dependencies' types are read once for all of them. Each diagnostic
 * is given as the page's line it points at.
 */
const compileAll = (snippets: readonly Snippet[]): string[][] => {
  const files = snippets.map((_code, index) => join(ROOT, 'src', `__docs_snippet_${index}__.ts`));
  const supplies = join(ROOT, 'src', '__docs_reader_supplies__.ts');
  const sources = new Map([
    ...files.map((file, index): [string, string] => [
      file,
      `${snippets[index].code}\nexport {};\n`,
    ]),
    [supplies, READER_SUPPLIES],
    ...Object.entries(READER_MODULES).map(([name, code]): [string, string] => [
      join(ROOT, 'src', name),
      code,
    ]),
  ]);
  const options: ts.CompilerOptions = {
    strict: true,
    noEmit: true,
    target: ts.ScriptTarget.ES2021,
    // ES2022 rather than the library's CommonJS: a page awaits at the top level.
    module: ts.ModuleKind.ES2022,
    moduleResolution: ts.ModuleResolutionKind.Node10,
    esModuleInterop: true,
    experimentalDecorators: true,
    emitDecoratorMetadata: true,
    skipLibCheck: true,
    types: ['node'],
    baseUrl: ROOT,
    paths: { nestlens: ['src/index.ts'], '@/*': ['src/*'] },
  };

  const host = ts.createCompilerHost(options);
  const getSourceFile = host.getSourceFile.bind(host);
  host.getSourceFile = (name, languageVersion, ...rest) => {
    const source = sources.get(name);
    return source === undefined
      ? getSourceFile(name, languageVersion, ...rest)
      : ts.createSourceFile(name, source, languageVersion);
  };
  const fileExists = host.fileExists.bind(host);
  host.fileExists = (name) => sources.has(name) || fileExists(name);

  const program = ts.createProgram([supplies, ...files], options, host);

  return files.map((file, index) => {
    const { where, offset, firstLine } = snippets[index];
    const page = where.slice(0, where.lastIndexOf(':'));
    return ts.getPreEmitDiagnostics(program, program.getSourceFile(file)).map((diagnostic) => {
      const message = ts.flattenDiagnosticMessageText(diagnostic.messageText, '\n');
      if (diagnostic.file === undefined || diagnostic.start === undefined) {
        return `${where}: TS${diagnostic.code}: ${message}`;
      }
      const { line } = diagnostic.file.getLineAndCharacterOfPosition(diagnostic.start);
      return `${page}:${firstLine + line - offset}: TS${diagnostic.code}: ${message}`;
    });
  });
};

describe('reading a section', () => {
  it('is not ended by a heading-like line inside a code block', () => {
    const page = [
      '## Setup',
      '',
      '```bash',
      '# install it',
      'npm install nestlens',
      '```',
      '',
      '```typescript',
      'NestLensModule.forRoot({});',
      '```',
      '',
      '## Next',
      '',
      '```typescript',
      'NestLensModule.forRoot({ enabled: false });',
      '```',
      '',
    ].join('\n');

    expect(snippetsIn(page, 'fixture.md', '## Setup').map(({ where }) => where)).toEqual([
      'docs/docs/fixture.md:8',
    ]);
  });
});

describe.each(SECTIONS.map(([page, heading]) => [page, heading ?? 'the whole page'] as const))(
  'the snippets of %s, %s',
  (page, heading) => {
    const snippets = snippetsOf(page, heading === 'the whole page' ? undefined : heading);
    let diagnostics: string[][] = [];

    beforeAll(() => {
      diagnostics = compileAll(snippets);
    }, 120_000);

    it('are found', () => {
      expect(snippets.length).toBeGreaterThan(0);
    });

    it.each(snippets.map((snippet, index) => [snippet.where, index]))(
      '%s compiles',
      (_where, index) => {
        expect(diagnostics[index]).toEqual([]);
      },
    );
  },
);
