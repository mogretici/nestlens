/**
 * Documentation consistency guard.
 *
 * The docs drifted from the code in the past (e.g. "18 watchers" while the code
 * had 19, "SQLite by default" while the default is in-memory). This test ties the
 * drift-prone, code-derivable facts back to the source of truth so the docs cannot
 * silently fall out of sync again — if someone adds a watcher or changes a default,
 * this test fails until the docs are updated.
 */
import { describe, it, expect } from 'vitest';
import { readFileSync, existsSync } from 'fs';
import { join } from 'path';
import { DEFAULT_CONFIG } from '../../nestlens.config';
import { GRAPHQL_DEFAULTS } from '../../watchers/graphql/types';
import { DataMaskerService, resolveSensitiveParams } from '../../core/data-masker.service';
import {
  ENTRY_PAYLOAD_SHAPES,
  PayloadShape,
  headerOriginOf,
} from '../../core/entry-payload-shapes';
import { compatibility } from '../support/ci-matrix';

const REPO_ROOT = join(__dirname, '..', '..', '..');
const docsDir = join(REPO_ROOT, 'docs', 'docs');

function readDoc(relPath: string): string {
  const full = join(docsDir, relPath);
  return readFileSync(full, 'utf8');
}

describe('Documentation consistency with code', () => {
  // The canonical watcher set, derived from the code (not hard-coded here).
  const watcherKeys = Object.keys(DEFAULT_CONFIG.watchers ?? {});
  const watcherCount = watcherKeys.length;

  it('has a non-trivial, code-derived watcher count', () => {
    // Sanity: guards against an empty/partial DEFAULT_CONFIG breaking the asserts below.
    expect(watcherCount).toBeGreaterThanOrEqual(19);
  });

  describe('watcher count is documented correctly', () => {
    it('intro.md states the correct watcher count and not the old "18"', () => {
      const intro = readDoc('intro.md');
      expect(intro).toContain(`${watcherCount} watchers`);
      expect(intro).not.toMatch(/18 watchers/);
    });

    /**
     * The social card is the preview every shared link shows, and it said
     * "18 Watchers" long after the intro was corrected: it is an image, so no
     * text search over the docs reached it. The PNGs are rendered from these
     * SVGs, so the SVGs are what to keep true.
     */
    it.each(['nestlens-social-card.svg', 'nestlens-devto-cover.svg'])(
      '%s states the correct watcher count',
      (file) => {
        const svg = readFileSync(join(REPO_ROOT, 'docs', 'static', 'img', file), 'utf8');
        expect(svg).toContain(`${watcherCount} Watchers`);
      },
    );

    it('basic-config.md lists every watcher key from the code', () => {
      const basicConfig = readDoc('configuration/basic-config.md');
      const missing = watcherKeys.filter((key) => !basicConfig.includes(`${key}:`));
      expect(missing).toEqual([]);
    });
  });

  describe('the Laravel Telescope comparison', () => {
    const page = () => readDoc('laravel-telescope.md');

    it('maps every watcher the code has', () => {
      const missing = watcherKeys.filter((key) => !page().includes(`[\`${key}\`]`));

      expect(missing).toEqual([]);
    });

    it('counts the watchers that are off by default the way the code does', () => {
      const defaults = (DEFAULT_CONFIG.watchers ?? {}) as Record<string, unknown>;
      const off = watcherKeys.filter((key) => defaults[key] === false);
      const words = [
        'eleven',
        'twelve',
        'thirteen',
        'fourteen',
        'fifteen',
        'sixteen',
        'seventeen',
        'eighteen',
        'nineteen',
      ];
      // A count past the list would read `The other undefined`, and fail as a
      // missing word rather than as a list that ran out.
      expect(words[off.length - 11]).toBeDefined();

      expect(page()).toContain(`The other ${words[off.length - 11]}`);
    });
  });

  describe('default storage driver is documented correctly', () => {
    it("the code default is 'memory'", () => {
      expect(DEFAULT_CONFIG.storage?.driver).toBe('memory');
    });

    it('watchers/overview.md does not claim SQLite is the default', () => {
      const overview = readDoc('watchers/overview.md');
      expect(overview).not.toMatch(/SQLite by default/i);
    });
  });

  describe('rate limiting default is documented correctly', () => {
    it('the code default is disabled (false)', () => {
      expect(DEFAULT_CONFIG.rateLimit).toBe(false);
    });
  });

  describe('no stale numbers linger', () => {
    it('intro.md states no test count, which is out of date the day it is written', () => {
      // "1,312 tests" was replaced by "1,400+ tests", and that by nothing that
      // checked it: the suite had passed 4,700 by the time anyone counted.
      const intro = readDoc('intro.md');
      expect(intro).not.toMatch(/\d[\d,]*\+? tests/);
    });
  });

  /**
   * The installation page lists the peers and their ranges, and the ranges are
   * what npm enforces. It had fallen behind `package.json`: better-sqlite3 at
   * `^11` while 12 and 13 were accepted, `bullmq`, `@nestjs/cache-manager`,
   * `graphql` and the MCP SDK absent, and `@nestjs/schedule` presented as a
   * declared peer when it is not one.
   */
  describe('the installation page states the peers package.json declares', () => {
    const manifest = JSON.parse(readFileSync(join(REPO_ROOT, 'package.json'), 'utf8')) as {
      peerDependencies: Record<string, string>;
    };
    const page = () => readDoc('getting-started/installation.md');

    it('names every peer with the range npm enforces', () => {
      const peers = Object.entries(manifest.peerDependencies);
      expect(peers.length).toBeGreaterThan(5);

      const missing = peers
        .filter(([name, range]) => !page().includes(`\`${name}\` ${range}`))
        .map(([name, range]) => `${name} ${range}`);

      expect(missing).toEqual([]);
    });

    it('presents no undeclared package as a peer', () => {
      const listed = [...page().matchAll(/^- `(@?[a-z0-9./-]+)` [\^~\d]/gm)].map((m) => m[1]);
      expect(listed.length).toBeGreaterThan(5);

      expect(listed.filter((name) => !(name in manifest.peerDependencies))).toEqual([]);
    });
  });

  /**
   * `maxResponseSize` was documented as "maximum response size to capture" and
   * nothing else, so raising it looked free. Someone set it to 5MB in
   * production, where every captured response of that size blocked the event
   * loop for tens of milliseconds. The option is only safe to expose if the
   * page exposing it says what it costs.
   */
  describe('the cost of raising maxResponseSize is documented', () => {
    const graphql = () => readDoc('watchers/graphql.md');

    it('states the default in bytes', () => {
      const { maxResponseSize } = GRAPHQL_DEFAULTS;
      expect(maxResponseSize).toBe(65536);
      expect(graphql()).toContain(`\`${maxResponseSize}\``);
    });

    it('carries measured per-operation costs rather than an adjective', () => {
      const doc = graphql();

      expect(doc).toMatch(/cost per operation/i);
      // The rows the table is useless without: the small case and the one that
      // caused the incident.
      expect(doc).toMatch(/70 KB/);
      expect(doc).toMatch(/4900 KB/);
      expect(doc).toMatch(/~27 ms/);
    });

    it('points at the benchmark that produced the figures', () => {
      expect(graphql()).toContain('benchmark:sanitizer');
    });
  });

  /**
   * `server` takes the dashboard off the application's socket, and the reason
   * to reach for it is a security one. Undocumented, everyone keeps the mounted
   * default — which is the arrangement the option exists to replace.
   */
  describe('the separate listener is documented', () => {
    it('is absent by default in the code', () => {
      expect(DEFAULT_CONFIG.server).toBeUndefined();
    });

    it('basic-config.md carries the option and says the address has no default', () => {
      const doc = readDoc('configuration/basic-config.md');

      expect(doc).toContain('server?: DashboardServerConfig');
      expect(doc).toMatch(/`host` has no default/);
    });

    it('the security page says authorization is still enforced there', () => {
      const doc = readDoc('security/network-isolation.md');

      expect(doc).toMatch(/allowedIps/);
      expect(doc).toMatch(/canAccess/);
    });
  });

  /**
   * The one change in 0.10.0 a user can see without reading the release notes:
   * a field that used to arrive as `***` now arrives readable.
   */
  describe('the narrowed GraphQL variable masking is documented', () => {
    const graphql = () => readDoc('watchers/graphql.md');

    it('says a term masks unless its tail only describes the value', () => {
      expect(graphql()).toMatch(/unless what follows the term only\s+describes the value/);
    });

    it('keeps the example of a name that no longer masks', () => {
      expect(graphql()).toContain('tokenCount');
    });

    it('names the plural forms that are covered', () => {
      // Narrowing to whole words dropped these on its first cut, which is a
      // worse failure than the over-matching it was fixing.
      const text = graphql();

      expect(text).toContain('tokens');
      expect(text).toContain('apiKeys');
    });

    it("says the watcher's list is the whole of the masking for GraphQL", () => {
      // The collector does not walk a marked payload, so a reader who assumes
      // there is a second pass behind this list will configure a leak.
      expect(graphql()).toMatch(/whole of the masking/i);
    });

    it('documents how to narrow the list', () => {
      const text = graphql();

      expect(text).toContain('{ replace:');
      expect(readDoc('security/data-masking.md')).toContain('{ replace:');
    });

    it("lists the collector's defaults that the watcher now carries", () => {
      // Named in the docs because they used to be masked by a pass that no
      // longer runs, and a reader auditing the list would not otherwise expect
      // them to be in it.
      const text = graphql();

      for (const term of ['cvv', 'card_number', 'social_security']) {
        expect(text).toContain(term);
      }
    });
  });

  describe('the limits of masking are documented', () => {
    const masking = () => readDoc('security/data-masking.md');

    /**
     * The overview promised *credit card numbers and personal data*. Card
     * numbers are masked by name; an email address, a phone number and a date
     * of birth are not — and a reader deploying this in production reads that
     * line as a promise about their users' data.
     */
    it('does not claim to mask personal data in general', () => {
      const masker = new DataMaskerService({});
      const masked = masker.maskBody({
        email: 'ada@example.com',
        phone: '+44 7700 900000',
        dateOfBirth: '1990-01-01',
      }) as Record<string, string>;

      // What the code does.
      expect(masked.email).toBe('ada@example.com');
      expect(masked.phone).toBe('+44 7700 900000');
      expect(masked.dateOfBirth).toBe('1990-01-01');

      // What the page says about it.
      const page = readDoc(join('security', 'data-masking.md'));
      expect(page).not.toMatch(/Credit card numbers and personal data/);
      expect(page).toMatch(/What it does not protect/);
      expect(page).toMatch(/sensitiveParams/);
    });

    it('says what masking cannot reach', () => {
      // Anyone storing production traffic needs to know which watchers record
      // values that no rule here can redact.
      expect(masking()).toMatch(/cannot be masked|Cannot Reach/i);
    });

    it('names the watchers whose values carry no field name', () => {
      const text = masking();

      for (const watcher of ['Query', 'Command', 'Redis', 'Cache', 'Mail']) {
        expect(text).toContain(watcher);
      }
    });

    it('says webhooks are sent the masked entry', () => {
      // Alerting sends data out of the process; a reader has to know whether
      // what leaves is redacted.
      expect(masking()).toMatch(/webhooks[\s\S]{0,120}after.{0,20}masking/i);
    });

    it('says that URLs and connection strings are masked', () => {
      const text = masking();

      expect(text).toContain('connectionString');
      expect(text).toMatch(/query strings inside urls/i);
    });

    it("states the rule for NestLens's own fields, and the code keeps to it", () => {
      const text = masking();
      expect(text).toContain(
        "a term masks your application's fields by what\nthey contain, and a field NestLens defines only when the term is its name.",
      );

      // The examples the page and the upgrade note give.
      const mask = (type: keyof typeof ENTRY_PAYLOAD_SHAPES, payload: object, terms: string[]) =>
        new DataMaskerService({ sensitiveParams: terms }).maskPayload(
          payload,
          ENTRY_PAYLOAD_SHAPES[type],
        ) as Record<string, unknown>;
      const REDACTED = '***REDACTED***';

      expect(mask('request', { statusCode: 503, body: { code: '1' } }, ['code'])).toEqual({
        statusCode: 503,
        body: { code: REDACTED },
      });
      expect(mask('request', { statusCode: 503 }, ['statusCode']).statusCode).toBe(REDACTED);
      expect(mask('log', { message: 'm', level: 'log' }, ['message']).message).toBe(REDACTED);
      expect(mask('query', { query: 'SELECT 1', duration: 1 }, ['query']).query).toBe(REDACTED);
      expect(mask('cache', { key: 'session:1', duration: 1 }, ['key']).key).toBe(REDACTED);
      expect(mask('redis', { keyPattern: 'session:*' }, ['key']).keyPattern).toBe(REDACTED);
      expect(mask('graphql', { operationName: 'Op', queryHash: 'h' }, ['name', 'query'])).toEqual({
        operationName: 'Op',
        queryHash: 'h',
      });
      expect(mask('gate', { userId: 42 }, ['id']).userId).toBe(REDACTED);
      expect(
        mask(
          'graphql',
          {
            errors: [
              { message: 'm', path: ['p'], locations: [{ line: 1, column: 2 }], extensions: {} },
            ],
          },
          ['error'],
        ).errors,
      ).toEqual([
        {
          message: REDACTED,
          path: ['p'],
          locations: [{ line: 1, column: 2 }],
          extensions: REDACTED,
        },
      ]);
      expect(
        mask('exception', { request: { method: 'POST', url: '/a', body: {} } }, ['req*']).request,
      ).toEqual({ method: 'POST', url: '/a', body: REDACTED });
      expect(mask('graphql', { errors: [] }, ['errors']).errors).toBe(REDACTED);
      expect(text).toContain(
        'A term that covers its\nname without being it still hides what is inside it',
      );
    });

    it('lists every default user field, and says where they apply', () => {
      const text = masking();
      const listed = text.slice(
        text.indexOf('### Default Masked User Fields'),
        text.indexOf('## Custom Masking'),
      );

      for (const term of ['password', 'passwordHash', 'password_hash', 'hashedPassword']) {
        expect(listed, term).toContain(`- \`${term}\``);
      }
      for (const where of [
        '`user`',
        '`userId`',
        '`userEmail`',
        '`userName`',
        '`userRoles`',
        'USER:',
      ]) {
        expect(listed, where).toContain(where);
      }
    });

    it('lists every default body and query term', () => {
      // `authorization` joined the defaults and the list stayed at nineteen.
      const text = masking();
      const listed = text.slice(text.indexOf('### Default Masked Body/Query Parameters'));

      for (const term of resolveSensitiveParams()) {
        expect(listed, term).toContain(`- \`${term}\``);
      }
    });

    it('names every container a term is matched against, as the collector classifies them', () => {
      // The collector compares terms with the application's names and never
      // with NestLens's own. Which keys are which is ENTRY_PAYLOAD_SHAPES; a
      // container missing from the page is one a reader cannot know a term
      // still reaches by its own name.
      const contentKeys = (shape: PayloadShape): string[] =>
        Object.entries(shape).flatMap(([key, rule]) =>
          rule === 'content' ||
          rule === 'user' ||
          rule === 'headers' ||
          headerOriginOf(rule)?.rule === 'content'
            ? [key]
            : typeof rule === 'object'
              ? contentKeys(rule)
              : [],
        );
      const keys = [...new Set(Object.values(ENTRY_PAYLOAD_SHAPES).flatMap(contentKeys))];
      const text = masking();
      const section = text.slice(
        text.indexOf('### What a Term Is Compared With'),
        text.indexOf('### Default Masked Body/Query Parameters'),
      );

      expect(keys.length).toBeGreaterThan(0);
      for (const key of keys) {
        expect(section, key).toContain(`\`${key}\``);
      }
    });

    it('lists every field read from a header, with that header', () => {
      // A reader hiding a header has to know which recorded fields go with
      // it: `userAgent` was stored in the clear beside a masked User-Agent.
      const copies = new Set(
        Object.values(ENTRY_PAYLOAD_SHAPES).flatMap((shape: PayloadShape) =>
          Object.entries(shape).flatMap(([key, rule]) => {
            const origin = headerOriginOf(rule);
            return origin ? [`${key} ${origin.header}`] : [];
          }),
        ),
      );
      const text = masking();
      const section = text.slice(
        text.indexOf('### What a Term Is Compared With'),
        text.indexOf('### Default Masked Body/Query Parameters'),
      );
      const rows = [...section.matchAll(/^\| `(\w+)` \| [^|]+ \| `([\w-]+)` \|$/gm)].map(
        ([, key, header]) => `${key} ${header}`,
      );

      expect(copies.size).toBeGreaterThan(0);
      expect(rows.sort()).toEqual([...copies].sort());
    });
  });

  describe('the cost of leaving NestLens running is documented', () => {
    const performance = () => readDoc('advanced/performance.md');

    it('carries a concurrency figure, not only a serial one', () => {
      // The serial latency number reads as "NestLens is free", and under 32
      // connections it was costing 85% of throughput. One number without the
      // other is how that went unnoticed.
      expect(performance()).toMatch(/benchmark:load/);
      expect(performance()).toMatch(/concurren/i);
    });

    it('names the idle cost, which is the question behind leaving it on', () => {
      expect(performance()).toMatch(/idle cpu/i);
    });

    it('documents sampling and what it does to correlation', () => {
      const text = performance();

      expect(text).toContain('sampling');
      // The property that makes it usable: whole requests, not scattered
      // entries.
      expect(text).toMatch(/kept\s*\n?\s*together or dropped together/);
    });

    it('says a settings block does not switch a watcher off', () => {
      expect(performance()).toMatch(/never turns a watcher off/i);
    });

    it('documents the shutdown deadline', () => {
      // An application that leaves NestLens on needs to know its shutdown is
      // bounded, and by how much.
      const text = performance();

      expect(text).toMatch(/shutting down/i);
      expect(text).toContain('three-second');
    });

    it('explains why per-request memory is off by default', () => {
      const text = performance();

      expect(text).toContain('captureMemory');
      expect(text).toMatch(/negative/i);
    });
  });

  describe('the README, which is what npm and GitHub show', () => {
    const readme = readFileSync(join(REPO_ROOT, 'README.md'), 'utf8');

    it('counts the watchers the way the code does', () => {
      // Written as "requests, queries, exceptions, jobs, and N more".
      const stated = readme.match(/and (\d+) more watchers/);

      expect(stated).not.toBeNull();
      expect(Number(stated?.[1]) + 4).toBe(watcherCount);
    });

    it('links to every watcher', () => {
      const linked = new Set([...readme.matchAll(/docs\/watchers\/([a-z-]+)"/g)].map((m) => m[1]));
      linked.delete('overview');

      // The badge strip is the only place a reader sees the whole list.
      expect(linked.size).toBe(watcherCount);
    });
  });

  /**
   * The package-contract spec ties the matrix floor to `engines`; nothing tied
   * the pages that tell a reader which Node to run. Node 20 left the matrix
   * eight minors after its end-of-life, and five pages, a workflow comment and
   * the contributor guide each had to be found by hand — the next change of
   * line would leave whichever one was missed promising a runtime nothing runs.
   */
  describe('the supported Node versions are the ones CI runs', () => {
    const matrix = compatibility();
    const nodes = matrix.nodes.map(Number);
    const nestjs = matrix.nestjs.map(Number);
    const { engines } = JSON.parse(readFileSync(join(REPO_ROOT, 'package.json'), 'utf8')) as {
      engines: { node: string };
    };
    /** `>=22.13.0` → `22.13.0` and `22.13` */
    const floor = engines.node.replace(/^>=\s*/, '');
    const shortFloor = floor.replace(/\.0$/, '');
    /** `[22, 24, 26]` → `22, 24 and 26` */
    const spoken = `${nodes.slice(0, -1).join(', ')} and ${nodes.at(-1)}`;

    it('reads both lists from the matrix, and a plain floor from engines', () => {
      expect(nodes.length).toBeGreaterThan(1);
      expect(nestjs.length).toBeGreaterThan(1);
      expect(floor).toMatch(/^\d+\.\d+\.\d+$/);
    });

    const nodeTableHeaders = (text: string): string[] =>
      text.split('\n').filter((line) => /^\| \| Node /.test(line));

    it('the versioning page tabulates every NestJS in the matrix against every Node in it', () => {
      const text = readDoc('getting-started/versioning-and-support.md');

      expect(nodeTableHeaders(text)).toEqual([
        `| | ${nodes.map((node) => `Node ${node}`).join(' | ')} |`,
      ]);

      const rows = text
        .split('\n')
        .filter((line) => /^\| \*\*NestJS \d+\*\* \|/.test(line))
        .map((line) => line.trim());

      expect(rows).toEqual(
        nestjs.map((major) => `| **NestJS ${major}** |${' ✅ |'.repeat(nodes.length)}`),
      );
    });

    it('the upgrade notes link to that table rather than keep a copy', () => {
      // A second copy sat under the 0.9 history and had to be edited with every
      // change of line, which is how history comes to describe the present.
      const text = readDoc('getting-started/upgrading.md');

      expect(nodeTableHeaders(text)).toEqual([]);
      expect(text).toContain('./versioning-and-support.md#supported-nestjs-and-node-versions');
    });

    it('the installation page states the engines floor and the lines tested', () => {
      const text = readDoc('getting-started/installation.md');

      expect(text).toContain(`- Node.js >= ${floor}\n`);
      expect(text).toContain(`tested against Node ${spoken} on each`);
    });

    it('the versioning page states the engines floor', () => {
      expect(readDoc('getting-started/versioning-and-support.md')).toContain(
        `\`engines\` asks for Node ${shortFloor} or newer`,
      );
    });

    it('the introduction states the lines tested', () => {
      expect(readDoc('intro.md')).toContain(`Node ${spoken},`);
    });

    it('the contributor guide states the engines floor', () => {
      const guide = readFileSync(join(REPO_ROOT, 'CONTRIBUTING.md'), 'utf8');

      expect(guide).toContain(`Node itself has to be ${shortFloor} or later`);
    });

    it('the auto-merge workflow names the matrix it waits for', () => {
      const autoMerge = readFileSync(
        join(REPO_ROOT, '.github', 'workflows', 'dependabot-auto-merge.yml'),
        'utf8',
      );

      expect(autoMerge).toContain(`# ${nestjs.join('/')} × Node ${nodes.join('/')} matrix`);
    });
  });

  describe('referenced docs exist', () => {
    it.each([
      'getting-started/installation.md',
      'configuration/basic-config.md',
      'security/network-isolation.md',
      'watchers/overview.md',
      'watchers/schedule.md',
      'dashboard/keyboard-shortcuts.md',
      'dashboard/navigation.md',
    ])('%s exists', (relPath) => {
      expect(existsSync(join(docsDir, relPath))).toBe(true);
    });
  });
});
