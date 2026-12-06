/**
 * No workflow cancels its predecessor on a pull request from a fork.
 *
 * `cancel-in-progress` cancels whichever run is *already going* when another
 * one in the same group starts, so it stands for "the newer commit wins" only
 * while runs start in the order they were created. Runs from a fork wait for a
 * maintainer to approve them, and approval decides the start order instead — an
 * older commit approved a moment too late starts second and cancels the run for
 * the head. It happened on #62: two runs cancelled, checks restarted by hand.
 *
 * So on a pull request the flag has to be an expression that reads the head
 * repository, and `true` is the wrong answer however reasonable it looks in a
 * new workflow. That is what this fails on — by file name, before it is merged.
 *
 * Following AAA (Arrange-Act-Assert).
 */
import { describe, it, expect } from 'vitest';
import { readdirSync, readFileSync } from 'fs';
import { join, resolve } from 'path';

const WORKFLOWS = resolve(__dirname, '..', '..', '.github', 'workflows');

interface Workflow {
  readonly file: string;
  readonly source: string;
}

const workflows = (): Workflow[] =>
  readdirSync(WORKFLOWS)
    .filter((file) => file.endsWith('.yml') || file.endsWith('.yaml'))
    .map((file) => ({ file, source: readFileSync(join(WORKFLOWS, file), 'utf8') }));

/** `pull_request`, not `pull_request_target` — only the first waits for approval. */
const runsOnPullRequests = ({ source }: Workflow): boolean => /^ {2}pull_request:/m.test(source);

const cancelInProgress = ({ source }: Workflow): string | undefined =>
  /^ {2}cancel-in-progress: (.+)$/m.exec(source)?.[1]?.trim();

describe('workflow concurrency', () => {
  const all = workflows();
  const onPullRequests = all.filter(runsOnPullRequests);

  it('reads the workflows', () => {
    expect(all.length).toBeGreaterThan(3);
    expect(onPullRequests.length).toBeGreaterThan(0);
  });

  it.each(onPullRequests.map(({ file }) => file))(
    '%s does not cancel a run started before it on a fork',
    (file) => {
      const workflow = onPullRequests.find((candidate) => candidate.file === file) as Workflow;
      const flag = cancelInProgress(workflow);

      if (flag === undefined) return;

      expect(flag).not.toBe('true');
      expect(flag).toContain('github.event.pull_request.head.repo.full_name');
    },
  );
});

/**
 * GitHub blocks `pull_request_target` on public repositories unless an Actions
 * policy allows it, enforced from 2 December 2026. A workflow on it starts and
 * fails before its first job, and the run page is the only place that says
 * why: the Dependabot auto-merge workflow failed that way twice, silently,
 * leaving security updates unmerged with every check green.
 */
describe('workflow triggers', () => {
  it.each(workflows().map(({ file }) => file))('%s does not run on pull_request_target', (file) => {
    const workflow = workflows().find((candidate) => candidate.file === file) as Workflow;

    expect(workflow.source).not.toMatch(/^(on:\s*|\s+)pull_request_target\b/m);
  });
});

/**
 * The auto-merge job waits for named workflows to exist before it reads "every
 * check passed": it once started before CI had created its runs, saw Vercel's
 * one check complete and merged #173 with the unit suite not yet begun. A name
 * there that no workflow carries, or one whose pull_request trigger is limited
 * by paths, would leave a security update waiting forever.
 */
describe('Dependabot auto-merge', () => {
  const autoMerge = workflows().find(
    ({ file }) => file === 'dependabot-auto-merge.yml',
  ) as Workflow;
  const required = /^ {10}required="([^"]+)"$/m.exec(autoMerge.source)?.[1]?.split(' ') ?? [];

  it('waits for named workflows', () => {
    expect(required.length).toBeGreaterThan(0);
  });

  it.each(required)('%s runs on every pull request', (name) => {
    const workflow = workflows().find(({ source }) =>
      new RegExp(`^name: ${name}$`, 'm').test(source),
    );

    expect(workflow, `no workflow is named ${name}`).toBeDefined();
    const trigger = /^ {2}pull_request:\n((?: {4}.*\n)*)/m.exec((workflow as Workflow).source);
    expect(trigger, `${name} does not run on pull_request`).not.toBeNull();
    expect(trigger?.[1] ?? '').not.toMatch(/^ {4}paths(-ignore)?:/m);
  });
});
