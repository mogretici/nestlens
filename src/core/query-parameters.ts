import { NestLensConfig } from '../nestlens.config';
import { environmentGate } from './environment-gate';

/**
 * Whether a query's parameters are recorded in this environment:
 * `watchers.query.captureParameters`, or by default whether this is an
 * environment a query plan may be asked in — development, local and test.
 *
 * Read by the query watcher, which records them or takes the values out of a
 * statement and its error, and by the collector, which takes the values a
 * failed query quotes out of every other entry its error reaches.
 */
export const recordsQueryParameters = (config: NestLensConfig): boolean => {
  const query = config.watchers?.query;
  const configured =
    typeof query === 'object' && query !== null ? query.captureParameters : undefined;

  return configured ?? environmentGate(config, undefined).allowed;
};
