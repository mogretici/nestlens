import { Entry, EntryType } from './types';
import { NestLensConfig } from './nestlens.config';
import { DEFAULT_ALWAYS, rateKeeps } from './core/sampling';
import { isThenable } from './core/thenable';
import { exceptionIsFailure, operationIsFailure } from './core/failures';

/**
 * A configuration written out for a job people keep having to write themselves.
 *
 * Recording only what failed, in production, takes five settings that are only
 * correct together — and one of them, the order in which sampling and the
 * filter run, is stated nowhere but in the collector's source. An application
 * reported reaching it at a hundred lines of configuration, arrived at by
 * reading `collector.service.ts`:
 *
 *   sampling.rate      0, so nothing ordinary is kept
 *   sampling.always    the types that are still kept — and `filter` never sees
 *                      what this drops, which is the part nobody guesses
 *   filter             narrows those types down to their failures
 *   captureResponse    off, because a payload is built before sampling is asked
 *   traceFieldResolvers off, for the same reason
 *
 * That is knowledge the library has and the reader should not need to
 * rediscover. `preset` puts it in the package.
 */
export type NestLensPreset = 'failures-only';

/** Types kept whatever the rate says, under `failures-only`. */
const FAILURE_TYPES: EntryType[] = ['exception', 'graphql', 'request', 'job', 'schedule'];

/**
 * Whether an entry is a failure, for the preset's own filter.
 *
 * Each is kept only when it went wrong — and a 4xx is deliberately not among
 * them: a malformed query, a bad request or a refused session is the caller's
 * mistake. Exceptions and operations go by the rule a failures webhook pages
 * by (`core/failures.ts`), so what is kept and what pages are the same.
 */
const isFailure = (entry: Entry): boolean => {
  switch (entry.type) {
    case 'exception':
      return exceptionIsFailure(entry);
    case 'graphql':
      return operationIsFailure(entry);
    case 'request':
      // A request whose handler threw is a failure however the application's
      // own exception filter answered it — a catch-all filter can turn any
      // exception into a 4xx, and is ahead of NestLens's exception watcher.
      return entry.payload.failed === true || (entry.payload.statusCode ?? 0) >= 500;
    case 'job':
    case 'schedule':
      return entry.payload.status === 'failed';
    default:
      return true;
  }
};

/**
 * The preset's own settings, which anything the application writes overrides.
 *
 * Written as a partial configuration rather than applied by hand so the
 * precedence is the ordinary one: preset first, application second.
 */
const FAILURES_ONLY: NestLensConfig = {
  sampling: { rate: 0, always: FAILURE_TYPES },
  watchers: {
    graphql: { enabled: true, captureResponse: false, traceFieldResolvers: false },
  },
};

const PRESETS: Record<NestLensPreset, NestLensConfig> = {
  'failures-only': FAILURES_ONLY,
};

/**
 * A preset's settings, with the application's own on top.
 *
 * `filter` is the one that composes rather than replaces: an application that
 * writes its own filter under `failures-only` means "the failures, and this
 * too" — replacing the preset's would quietly record everything again. It is
 * asked only about what the preset keeps, and awaited when it answers with a
 * promise: compared with `false` unawaited, a promise kept everything.
 *
 * A rate the application writes keeps what it picks. The preset's filter
 * narrows the types `always` names to their failures, and it used to do so to
 * the requests the rate had picked as well: `sampling: { rate: 0.05 }` beside
 * the preset kept no request that worked, so the setting did nothing. Now the
 * rate means what it means without a preset — one request in twenty, whole —
 * and the failures are kept on top.
 *
 * The rate is asked here only about the types `always` names, which the
 * sampler passed without asking it. Every other type the sampler has already
 * decided, and an entry no request owns is decided by a coin flip: asked
 * again, it flipped a second one, and a rate of 0.05 kept one cron job in four
 * hundred.
 */
export const applyPreset = (config: NestLensConfig): NestLensConfig => {
  if (!config.preset) return config;

  const preset = PRESETS[config.preset];
  const sampling = { ...preset.sampling, ...config.sampling };
  const sampled = rateKeeps(sampling.rate ?? 1);
  const always = new Set<EntryType>(sampling.always ?? DEFAULT_ALWAYS);
  const own = config.filter;

  const kept = (entry: Entry): boolean =>
    !always.has(entry.type) || (sampled?.(entry) ?? true) || isFailure(entry);
  const filter = own
    ? (entry: Entry): boolean | Promise<boolean> => {
        if (!kept(entry)) return false;
        const answer = own(entry);
        return isThenable(answer)
          ? Promise.resolve(answer).then((value) => value !== false)
          : answer !== false;
      }
    : kept;

  return {
    ...preset,
    ...config,
    sampling,
    filter,
    watchers: {
      ...preset.watchers,
      ...config.watchers,
      graphql: mergeGraphQL(preset.watchers?.graphql, config.watchers?.graphql),
    },
  };
};

/**
 * The preset's GraphQL settings under whatever the application asked for.
 *
 * `watchers.graphql` is a boolean as often as an object, and `false` has to
 * keep meaning off: a preset does not get to turn a watcher on that somebody
 * turned off.
 */
type GraphQLSetting = NonNullable<NestLensConfig['watchers']>['graphql'];

const mergeGraphQL = (fromPreset: GraphQLSetting, fromConfig: GraphQLSetting): GraphQLSetting => {
  if (fromConfig === false) return false;
  if (fromConfig === undefined || fromConfig === true) return fromPreset;
  if (typeof fromPreset === 'object') return { ...fromPreset, ...fromConfig };

  return fromConfig;
};
