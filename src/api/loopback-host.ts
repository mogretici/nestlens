import { isIP } from 'node:net';

/** The parts of an Express or Fastify request this reads. */
export interface HostedRequest {
  headers: Record<string, string | string[] | undefined>;
  socket?: { localAddress?: string };
  /** Fastify's request wraps Node's. */
  raw?: { socket?: { localAddress?: string } };
}

const isLoopbackAddress = (address: string | undefined): boolean => {
  if (!address) return false;
  const bare = address.toLowerCase().replace(/^::ffff:/, '');
  if (bare === '::1') return true;
  return isIP(bare) === 4 && bare.startsWith('127.');
};

/**
 * The hostname of a `Host` header, lower-cased, without its port.
 *
 * `[::1]:3000` is `::1`; anything that does not parse as a host is returned as
 * it came, which no allowed name matches.
 */
export const hostnameOf = (host: string): string => {
  const trimmed = host.trim().toLowerCase();
  if (trimmed.startsWith('[')) {
    const end = trimmed.indexOf(']');
    return end > 0 ? trimmed.slice(1, end) : trimmed;
  }
  const colon = trimmed.lastIndexOf(':');
  return colon >= 0 && trimmed.indexOf(':') === colon ? trimmed.slice(0, colon) : trimmed;
};

const isLoopbackName = (hostname: string): boolean =>
  hostname === 'localhost' || hostname.endsWith('.localhost') || isLoopbackAddress(hostname);

/**
 * Whether a request under this `Host` may reach NestLens over this connection.
 *
 * DNS rebinding points an attacker's name at `127.0.0.1` after the browser
 * has loaded the attacker's page, which then talks to the developer's
 * application as its own origin: same-origin to the browser, a loopback client
 * to the IP whitelist. The one thing that still names the attacker is `Host`.
 * So a connection that arrived on a loopback address is answered only under a
 * loopback name — `localhost`, `*.localhost`, `127.x.x.x`, `[::1]` — or one the
 * application listed. A connection on any other address is a real network
 * path, and its `Host` is whatever name the application is served under.
 *
 * A request without a `Host` is not a browser's, which always sends one.
 */
export const isHostAllowed = (
  request: HostedRequest,
  allowedHosts: readonly string[] | undefined,
): boolean => {
  const local = request.socket?.localAddress ?? request.raw?.socket?.localAddress;
  if (!isLoopbackAddress(local)) return true;

  const header = request.headers.host;
  const host = Array.isArray(header) ? header[0] : header;
  if (host === undefined) return true;

  const hostname = hostnameOf(host);
  if (isLoopbackName(hostname)) return true;

  return allowedHosts?.some((allowed) => hostnameOf(allowed) === hostname) === true;
};
