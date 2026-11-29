/**
 * The example application records through the integrations a user wires.
 *
 * The example is what the Playwright suite drives and what the documentation's
 * screenshots show. It used to fill most tabs by handing entries straight to
 * `CollectorService.collect()` — twenty-two call sites, every one of them a
 * fabricated query, job, mail or cache hit — so the E2E suite never ran a real
 * watcher integration, and since 0.20.0 the dashboard marked those tabs
 * `waiting` while they showed data. An entry the example writes itself proves
 * nothing about the watcher that should have written it.
 *
 * Nothing under `example/src` may name the collector: an entry reaches the
 * dashboard through TypeORM, the cache manager, the event emitter and the rest,
 * or through a watcher's own manual API where the watcher is manual by nature.
 *
 * Jobs and Redis commands are recorded only when the example has `REDIS_URL`,
 * so every E2E job that installs the example runs a Redis service and hands
 * its address on; without one those two watchers are never exercised in CI.
 *
 * Following AAA (Arrange-Act-Assert).
 */
import { describe, it, expect } from 'vitest';
import { readdirSync, readFileSync } from 'fs';
import { join, relative } from 'path';
import { parse } from 'yaml';

const ROOT = join(__dirname, '..', '..');
const EXAMPLE_SOURCES = join(ROOT, 'example', 'src');

const FORBIDDEN: readonly { readonly pattern: RegExp; readonly says: string }[] = [
  { pattern: /\bCollectorService\b/, says: 'names CollectorService' },
  { pattern: /\.collect\(\s*['"`]/, says: "calls collect('<type>', …)" },
];

/** What a source file does that only a watcher should. */
const violations = (source: string): string[] =>
  FORBIDDEN.filter(({ pattern }) => pattern.test(source)).map(({ says }) => says);

const typeScriptFiles = (directory: string): string[] =>
  readdirSync(directory, { withFileTypes: true }).flatMap((entry) => {
    const path = join(directory, entry.name);
    if (entry.isDirectory()) return typeScriptFiles(path);
    return entry.name.endsWith('.ts') ? [path] : [];
  });

describe('the example application', () => {
  const files = typeScriptFiles(EXAMPLE_SOURCES);

  it('has sources to check', () => {
    expect(files.length).toBeGreaterThan(10);
  });

  it('never writes an entry itself', () => {
    const found = files.flatMap((file) =>
      violations(readFileSync(file, 'utf8')).map((says) => `${relative(ROOT, file)} ${says}`),
    );

    expect(found).toEqual([]);
  });
});

interface WorkflowJob {
  readonly services?: Record<string, { readonly image?: string }>;
  readonly env?: Record<string, string>;
  readonly steps?: readonly { readonly run?: string; readonly 'working-directory'?: string }[];
}

const e2eJobs = (): [string, WorkflowJob][] => {
  const workflow = parse(readFileSync(join(ROOT, '.github', 'workflows', 'e2e.yml'), 'utf8')) as {
    jobs: Record<string, WorkflowJob>;
  };

  return Object.entries(workflow.jobs).filter(([, job]) =>
    (job.steps ?? []).some(
      (step) => step['working-directory'] === 'example' && /^npm ci\b/.test(step.run ?? ''),
    ),
  );
};

describe('the E2E workflow', () => {
  it('installs the example somewhere', () => {
    expect(e2eJobs().map(([name]) => name)).not.toEqual([]);
  });

  it.each(e2eJobs().map(([name, job]) => [name, job] as const))(
    '%s gives the example a Redis to record jobs and commands against',
    (_name, job) => {
      expect(job.services?.redis?.image).toMatch(/^redis:/);
      expect(job.env?.REDIS_URL).toBe('redis://localhost:6379');
    },
  );
});

describe('the check', () => {
  it('finds an import of the collector and a call to it', () => {
    const source = [
      "import { CollectorService } from 'nestlens';",
      'await this.collector.collect("query", { query: "SELECT 1" });',
    ].join('\n');

    expect(violations(source)).toEqual(['names CollectorService', "calls collect('<type>', …)"]);
  });

  it('finds a call through a collector reached some other way', () => {
    expect(violations("app.get(token).collect('mail', payload)")).toEqual([
      "calls collect('<type>', …)",
    ]);
  });

  it('leaves code that only uses a watcher alone', () => {
    const source = [
      "import { GateWatcher } from 'nestlens';",
      "this.gateWatcher.trackCheck('viewReports', 'view', true);",
      'const rows = items.filter(Boolean);',
    ].join('\n');

    expect(violations(source)).toEqual([]);
  });
});
