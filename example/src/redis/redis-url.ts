/** `REDIS_URL`, when the environment sets one. */
export const redisUrl = (): string | undefined =>
  process.env.REDIS_URL?.trim() || undefined;
