/**
 * What a masked value is recorded as, unless `security.dataMasking.maskReplacement`
 * says otherwise.
 *
 * One string for every watcher. The collector wrote `***REDACTED***`, the
 * request and GraphQL watchers `***`, the HTTP client watcher `********` and
 * the Redis watcher `***MASKED***`, so a reader searching entries for what
 * was masked had four strings to know, and a configured `maskReplacement`
 * reached only the first.
 */
export const DEFAULT_MASK_REPLACEMENT = '***REDACTED***';

/** The replacement a configuration asks for, or the default. */
export const maskReplacementOf = (configured?: string): string =>
  configured ?? DEFAULT_MASK_REPLACEMENT;
