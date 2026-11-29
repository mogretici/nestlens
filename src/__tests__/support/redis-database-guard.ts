/**
 * Refuses any Redis connection the suite makes to a database other than 12 or 13.
 *
 * The suites run against whatever Redis `REDIS_URL` names, which on a
 * developer's machine is the one holding their own data. Each suite used to
 * pick a database of its own — 3, 4, 6, 9, 10, 11, 14 and 15, and 0 for one
 * that compared two databases — so a run wrote into eight databases nobody had
 * set aside, database 0 included. A key prefix keeps the keys apart; it does
 * not stop a write landing beside an application's data.
 *
 * Checked on the client rather than in the source: a client given no database
 * connects to 0, and no scan of the specs sees a number that is not written.
 * Only connections to the server under test are checked — `REDIS_URL`'s host
 * and port, and loopback port 6379 — so a client pointed at a dead port to
 * measure a failure is left alone.
 */
import Redis from 'ioredis';

export const TEST_REDIS_DATABASES: readonly number[] = [12, 13];

const installed = Symbol.for('nestlens.test.redisDatabaseGuard');
const LOOPBACK = new Set(['127.0.0.1', 'localhost', '::1', '[::1]']);

interface Endpoint {
  host: string;
  port: number;
}

const normalise = (host: string): string => (LOOPBACK.has(host) ? 'loopback' : host);

const guardedEndpoints = (): Endpoint[] => {
  const endpoints: Endpoint[] = [{ host: 'loopback', port: 6379 }];
  const configured = process.env.REDIS_URL;
  if (!configured) return endpoints;

  try {
    const url = new URL(configured);
    endpoints.push({ host: normalise(url.hostname), port: Number(url.port || 6379) });
  } catch {
    // Not a URL this can read; the loopback default still stands.
  }

  return endpoints;
};

/** Whether a connection to this host, port and database is one the suite may make. */
export const isAllowedTestConnection = (host: string, port: number, db: number): boolean => {
  const target = normalise(host);
  const guarded = guardedEndpoints().some(
    (endpoint) => endpoint.host === target && endpoint.port === port,
  );

  return !guarded || TEST_REDIS_DATABASES.includes(db);
};

const refusal = (host: string, port: number, db: number): Error =>
  new Error(
    `A test connected to Redis database ${db} at ${host}:${port}. The suites use databases ` +
      `${TEST_REDIS_DATABASES.join(' and ')} only, with a key prefix of their own: the Redis ` +
      'REDIS_URL names can hold real data. See src/__tests__/support/redis-database-guard.ts',
  );

interface Guarded {
  options: { host?: string; port?: number; db?: number };
}

interface SentCommand {
  name: string;
  args: unknown[];
  reject?: (error: Error) => void;
  promise?: Promise<unknown>;
}

export const installRedisDatabaseGuard = (): void => {
  const prototype = Redis.prototype as Redis & { [installed]?: true };

  if (prototype[installed]) return;
  prototype[installed] = true;

  const connect = prototype.connect;
  prototype.connect = function guardedConnect(this: Redis, ...args: Parameters<Redis['connect']>) {
    const { host = 'localhost', port = 6379, db = 0 } = (this as unknown as Guarded).options;
    if (!isAllowedTestConnection(host, port, db)) throw refusal(host, port, db);

    return connect.apply(this, args);
  };

  const sendCommand = prototype.sendCommand as unknown as (
    this: Redis,
    command: SentCommand,
    ...rest: unknown[]
  ) => unknown;
  (prototype as unknown as { sendCommand: typeof sendCommand }).sendCommand = function guardedSend(
    this: Redis,
    command: SentCommand,
    ...rest: unknown[]
  ): unknown {
    if (command.name === 'select') {
      const { host = 'localhost', port = 6379 } = (this as unknown as Guarded).options;
      const db = Number(command.args[0]);
      if (!isAllowedTestConnection(host, port, db)) {
        const error = refusal(host, port, db);
        if (!command.reject || !command.promise) return Promise.reject(error);
        command.reject(error);
        return command.promise;
      }
    }

    return sendCommand.call(this, command, ...rest);
  };
};
