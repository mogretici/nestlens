/**
 * Why the suite cannot run under this Node, or `undefined` when it can.
 *
 * better-sqlite3 is a native addon built for one Node ABI, at install time.
 * Running the suite under another Node — a shell whose default is not the one
 * `npm ci` ran under — failed 242 tests one by one, each with the same
 * `NODE_MODULE_VERSION` error deep in its output, and read like a broken
 * storage layer. One line before any test runs says what it is.
 */
export const nativeAddonProblem = (load: () => void): string | undefined => {
  try {
    load();
    return undefined;
  } catch (error) {
    const reason = (error instanceof Error ? error.message : String(error)).replace(/\s+/g, ' ');

    return (
      `better-sqlite3's native addon does not load under Node ${process.version} ` +
      `(ABI ${process.versions.modules}): ${reason}\n` +
      'node_modules was installed under another Node. Run the suite under the Node you ' +
      'installed with, or rebuild the addon for this one: npm rebuild better-sqlite3'
    );
  }
};
