/**
 * Waits until npm would install a version, not merely list it.
 *
 * `npm view` reads the full packument; `npm install` and `npx` read the
 * abbreviated one (`Accept: application/vnd.npm.install-v1+json`), and the
 * registry's CDN caches the two separately. The 0.20.0 release saw
 * `npm view nestlens-mcp@0.20.0` succeed and `npx nestlens-mcp@0.20.0` fail
 * with ETARGET ten seconds later, on both runners. So the wait asks the
 * document install asks for, for every package install will need — with the
 * Accept header npm sends, byte for byte: 0.20.1 waited on the bare media
 * type, saw the version, and npx still got the stale document, because the CDN
 * keeps a copy per header value. `registry-wait.spec.ts` compares this with
 * the header in the npm the repository pins.
 */

export const INSTALL_ACCEPT =
  'application/vnd.npm.install-v1+json; q=1.0, application/json; q=0.8, */*';
const DEFAULT_REGISTRY = 'https://registry.npmjs.org/';

const registryUrl = (registry, name) =>
  new URL(name.replaceAll('/', '%2f'), registry.endsWith('/') ? registry : `${registry}/`);

/** Whether the abbreviated packument for `name` lists `version`. */
export async function installable(
  name,
  version,
  { registry = DEFAULT_REGISTRY, fetchImpl = fetch } = {},
) {
  const response = await fetchImpl(registryUrl(registry, name), {
    headers: { accept: INSTALL_ACCEPT },
  });
  if (!response.ok) return false;

  const packument = await response.json();
  return Boolean(packument?.versions?.[version]);
}

/**
 * Resolves once every `[name, version]` is installable, polling every
 * `intervalMs`; rejects after `attempts` rounds with the packages still missing.
 */
export async function waitForInstallable(
  packages,
  {
    attempts,
    intervalMs,
    registry = process.env.npm_config_registry || DEFAULT_REGISTRY,
    fetchImpl = fetch,
    sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms)),
    log = console.log,
  },
) {
  let missing = packages;

  for (let attempt = 1; attempt <= attempts; attempt += 1) {
    const ready = await Promise.all(
      missing.map(([name, version]) =>
        installable(name, version, { registry, fetchImpl }).catch(() => false),
      ),
    );
    missing = missing.filter((_, index) => !ready[index]);
    if (missing.length === 0) return;

    log(
      `  … waiting for ${missing.map(([name, version]) => `${name}@${version}`).join(', ')} ` +
        `to be installable (${attempt}/${attempts})`,
    );
    if (attempt < attempts) await sleep(intervalMs);
  }

  throw new Error(
    `${missing.map(([name, version]) => `${name}@${version}`).join(', ')} never became installable`,
  );
}

const NOT_TARGET = /\bETARGET\b|\bnotarget\b/;

/**
 * Runs `attempt` again while what it printed says npm found no such version,
 * up to `retries` more times, and returns the last result whatever it was.
 *
 * The wait above reads the document install reads, and still an install right
 * after it can get ETARGET from another copy of that document: 0.21.4's
 * library smoke jobs saw the version installable on the sixteenth round and
 * failed on the next command, on both runners. A version npm says does not
 * exist is worth asking about again rather than failing a release that did
 * publish. Any other failure is returned at once.
 */
export async function retryWhileNotTarget(
  attempt,
  {
    retries,
    intervalMs,
    label,
    sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms)),
    log = console.log,
  },
) {
  let result = await attempt();
  for (let retry = 1; retry <= retries && NOT_TARGET.test(result?.stderr ?? ''); retry += 1) {
    log(`  … npm could not see ${label} yet, asking again (${retry}/${retries})`);
    await sleep(intervalMs);
    result = await attempt();
  }
  return result;
}
