/**
 * The post-release smoke tests wait for what `npm install` reads.
 *
 * 0.20.0 published both packages, then failed both nestlens-mcp smoke jobs:
 * `npm view nestlens-mcp@0.20.0` answered — it reads the full packument — and
 * `npx nestlens-mcp@0.20.0` failed with ETARGET ten seconds later, because
 * install reads the abbreviated packument and the CDN caches the two apart.
 * The MCP Registry job, which needs the smoke tests, was skipped.
 *
 * Following AAA (Arrange-Act-Assert).
 */
import { describe, it, expect } from 'vitest';
import { readFileSync } from 'fs';
import { join, resolve } from 'path';
import {
  INSTALL_ACCEPT,
  installable,
  retryWhileNotTarget,
  waitForInstallable,
  type FetchLike,
} from '../../scripts/registry-wait.mjs';

const ROOT = resolve(__dirname, '..', '..');

/** A registry whose abbreviated documents list `published[name]`, one round at a time. */
const registry = (rounds: Record<string, string[]>[]) => {
  const requests: { url: string; accept: string }[] = [];
  let round = 0;
  const fetchImpl: FetchLike = async (url, init) => {
    requests.push({ url: url.toString(), accept: init.headers.accept });
    const name = decodeURIComponent(url.pathname.slice(1));
    const versions = rounds[Math.min(round, rounds.length - 1)][name] ?? [];
    return {
      ok: true,
      json: async () => ({ versions: Object.fromEntries(versions.map((v) => [v, {}])) }),
    };
  };
  return { fetchImpl, requests, next: () => (round += 1) };
};

describe('registry-wait', () => {
  it('asks for the abbreviated packument, the document npm install reads', async () => {
    // Arrange
    const { fetchImpl, requests } = registry([{ 'nestlens-mcp': ['0.20.0'] }]);

    // Act
    const ready = await installable('nestlens-mcp', '0.20.0', { fetchImpl });

    // Assert
    expect(ready).toBe(true);
    expect(requests).toEqual([
      {
        url: 'https://registry.npmjs.org/nestlens-mcp',
        accept: INSTALL_ACCEPT,
      },
    ]);
  });

  it('sends the Accept header npm sends, byte for byte', () => {
    // The CDN keeps a copy per header value: 0.20.1 waited on the bare media
    // type, saw the version, and npx kept getting the stale corgi document.
    const pacote = readFileSync(
      join(ROOT, 'node_modules', 'npm', 'node_modules', 'pacote', 'lib', 'registry.js'),
      'utf8',
    );
    const corgi = /const corgiDoc = '([^']+)'/.exec(pacote)?.[1];

    expect(corgi).toBeDefined();
    expect(INSTALL_ACCEPT).toBe(corgi);
  });

  it.each(['smoke-published-package.mjs', 'smoke-mcp-package.mjs'])(
    '%s installs with prefer-online, so a retry is not answered from npm’s cache',
    (script) => {
      const source = readFileSync(join(ROOT, 'scripts', script), 'utf8');

      expect(source).toContain("npm_config_prefer_online: 'true'");
    },
  );

  it('escapes a scoped name the way the registry expects', async () => {
    // Arrange
    const { fetchImpl, requests } = registry([{ '@scope/pkg': ['1.0.0'] }]);

    // Act
    const ready = await installable('@scope/pkg', '1.0.0', {
      fetchImpl,
      registry: 'https://registry.example.test',
    });

    // Assert
    expect(ready).toBe(true);
    expect(requests[0]?.url).toBe('https://registry.example.test/@scope%2fpkg');
  });

  it('waits for every package the install needs, not only the one it names', async () => {
    // Arrange: the wrapper appears first, the library it pins one round later.
    const { fetchImpl, next } = registry([
      { 'nestlens-mcp': ['0.20.0'], nestlens: ['0.19.1'] },
      { 'nestlens-mcp': ['0.20.0'], nestlens: ['0.20.0'] },
    ]);
    const logged: string[] = [];

    // Act
    await waitForInstallable(
      [
        ['nestlens-mcp', '0.20.0'],
        ['nestlens', '0.20.0'],
      ],
      {
        attempts: 5,
        intervalMs: 1,
        fetchImpl,
        sleep: async () => {
          next();
        },
        log: (line) => logged.push(line),
      },
    );

    // Assert
    expect(logged).toEqual(['  … waiting for nestlens@0.20.0 to be installable (1/5)']);
  });

  it('gives up after its attempts and names what never appeared', async () => {
    // Arrange
    const { fetchImpl } = registry([{ 'nestlens-mcp': ['0.19.1'] }]);
    let slept = 0;

    // Act
    const waiting = waitForInstallable([['nestlens-mcp', '0.20.0']], {
      attempts: 3,
      intervalMs: 1,
      fetchImpl,
      sleep: async () => {
        slept += 1;
      },
      log: () => undefined,
    });

    // Assert
    await expect(waiting).rejects.toThrow('nestlens-mcp@0.20.0 never became installable');
    expect(slept).toBe(2);
  });

  it('treats a registry error as not yet installable rather than failing the wait', async () => {
    // Arrange
    let calls = 0;
    const fetchImpl: FetchLike = async () => {
      calls += 1;
      if (calls === 1) throw new Error('ECONNRESET');
      return { ok: true, json: async () => ({ versions: { '0.20.0': {} } }) };
    };

    // Act / Assert
    await expect(
      waitForInstallable([['nestlens', '0.20.0']], {
        attempts: 2,
        intervalMs: 1,
        fetchImpl,
        sleep: async () => undefined,
        log: () => undefined,
      }),
    ).resolves.toBeUndefined();
  });

  it.each(['smoke-published-package.mjs', 'smoke-mcp-package.mjs'])(
    '%s waits through it, not through npm view',
    (script) => {
      // Arrange
      const source = readFileSync(join(ROOT, 'scripts', script), 'utf8');

      // Assert
      expect(source).toContain("from './registry-wait.mjs'");
      expect(source).not.toMatch(/\['view'/);
    },
  );

  it('the MCP smoke waits for the library too, which the wrapper pins', () => {
    const source = readFileSync(join(ROOT, 'scripts', 'smoke-mcp-package.mjs'), 'utf8');

    expect(source).toMatch(/\['nestlens-mcp', target\],\s*\['nestlens', target\]/);
  });

  /**
   * The wait read an installable document and the install that followed still
   * got ETARGET: on 0.21.4 the library's smoke jobs saw nestlens@0.21.4
   * installable on the sixteenth round and failed on the next command, on both
   * runners, from another copy of the same document. The install is asked
   * again rather than the release reported broken.
   */
  it('asks again while npm says the version does not exist, then returns the answer', async () => {
    // Arrange
    const answers = [
      { stderr: 'npm error code ETARGET\nnpm error notarget No matching version found' },
      { stderr: 'npm error notarget No matching version found for nestlens@0.21.4.' },
      { stderr: '' },
    ];
    let calls = 0;
    let slept = 0;

    // Act
    const result = await retryWhileNotTarget(async () => answers[calls++], {
      retries: 6,
      intervalMs: 1,
      label: 'nestlens@0.21.4',
      sleep: async () => {
        slept += 1;
      },
      log: () => undefined,
    });

    // Assert
    expect(result).toEqual({ stderr: '' });
    expect(calls).toBe(3);
    expect(slept).toBe(2);
  });

  it('returns any other failure at once, and the last ETARGET once its retries run out', async () => {
    // Arrange
    let calls = 0;
    const other = { stderr: 'npm error code E404' };
    const notTarget = { stderr: 'npm error code ETARGET' };

    // Act
    const failed = await retryWhileNotTarget(async () => (calls++, other), {
      retries: 6,
      intervalMs: 1,
      label: 'x',
      sleep: async () => undefined,
      log: () => undefined,
    });
    const callsForOther = calls;
    calls = 0;
    const exhausted = await retryWhileNotTarget(async () => (calls++, notTarget), {
      retries: 2,
      intervalMs: 1,
      label: 'x',
      sleep: async () => undefined,
      log: () => undefined,
    });

    // Assert
    expect(failed).toBe(other);
    expect(callsForOther).toBe(1);
    expect(exhausted).toBe(notTarget);
    expect(calls).toBe(3);
  });

  it('both smoke tests ask the install again on ETARGET', () => {
    for (const script of ['smoke-published-package.mjs', 'smoke-mcp-package.mjs']) {
      expect(readFileSync(join(ROOT, 'scripts', script), 'utf8')).toContain('retryWhileNotTarget(');
    }
  });
});
