import { describe, it, expect } from 'vitest';
import { nativeAddonProblem } from './support/native-addons';

describe('a suite run under a Node the addons were not built for', () => {
  it('says which Node, why, and what to do', () => {
    const problem = nativeAddonProblem(() => {
      throw new Error(
        "The module 'better_sqlite3.node'\nwas compiled against a different Node.js version",
      );
    });

    expect(problem).toContain(`Node ${process.version}`);
    expect(problem).toContain(`ABI ${process.versions.modules}`);
    expect(problem).toContain("The module 'better_sqlite3.node' was compiled against");
    expect(problem).toContain('npm rebuild better-sqlite3');
  });

  it('has nothing to say when the addon loads', () => {
    expect(nativeAddonProblem(() => undefined)).toBeUndefined();
  });
});
