/**
 * A Redis error, said without the address: `connect ECONNREFUSED host:port`
 * would put the server's host in the log, which NestLens shows on its
 * dashboard.
 */
export const errorCode = (error: unknown): string => {
  const { code, name } = (error ?? {}) as { code?: unknown; name?: unknown };
  if (typeof code === 'string' && code !== '') return code;
  if (typeof name === 'string' && name !== '') return name;
  return 'unknown error';
};

/**
 * An `error` listener that logs a code once, until a different one comes.
 *
 * ioredis and BullMQ emit `error` on every failed reconnect — every couple of
 * seconds while Redis is down — and an emitter with no listener prints each
 * one in full, address included. One line per change says the same.
 */
export const logEachNewCode = (
  log: (message: string) => void,
  what: string,
): ((error: unknown) => void) => {
  let last: string | undefined;
  return (error) => {
    const code = errorCode(error);
    if (code === last) return;
    last = code;
    log(`${what}: ${code}`);
  };
};
