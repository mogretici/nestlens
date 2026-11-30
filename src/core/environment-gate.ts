import { NestLensConfig } from '../nestlens.config';

/**
 * Where an action that reaches the application — a replayed request, a query
 * plan asked of its database — is allowed unless a configuration lists more:
 * the environments `authorization.allowedEnvironments` lets the dashboard into
 * by default, without production.
 */
export const DEFAULT_ACTION_ENVIRONMENTS: readonly string[] = ['development', 'local', 'test'];

export interface EnvironmentGate {
  /** Whether the current environment is one of those allowed. */
  allowed: boolean;
  /** The current environment, `development` when the variable is unset. */
  environment: string;
  /** The variable it was read from: `authorization.environmentVariable`, or `NODE_ENV`. */
  variable: string;
}

/**
 * The environment NestLens is running in: the value of the variable
 * `authorization.environmentVariable` names, `NODE_ENV` by default, and
 * `development` when it is unset — read the one way everywhere that asks.
 */
export const currentEnvironment = (
  config: Pick<NestLensConfig, 'authorization'>,
): Pick<EnvironmentGate, 'environment' | 'variable'> => {
  const variable = config.authorization?.environmentVariable || 'NODE_ENV';
  return { environment: process.env[variable] || 'development', variable };
};

/** Whether that environment is `production`, where `stackTraceSanitization: 'partial'` acts. */
export const isProductionEnvironment = (config: Pick<NestLensConfig, 'authorization'>): boolean =>
  currentEnvironment(config).environment === 'production';

/**
 * Whether an action may run in the current environment.
 *
 * Read the way `NestLensGuard` reads `authorization.allowedEnvironments`: from
 * the variable `authorization.environmentVariable` names, `undefined` meaning
 * {@link DEFAULT_ACTION_ENVIRONMENTS} and `null` every environment. So the
 * dashboard may be allowed in production while what it can run there is not,
 * until the action's own list says so.
 */
export const environmentGate = (
  config: NestLensConfig,
  allowedEnvironments: readonly string[] | null | undefined,
): EnvironmentGate => {
  const { environment, variable } = currentEnvironment(config);
  const allowed =
    allowedEnvironments === undefined ? DEFAULT_ACTION_ENVIRONMENTS : allowedEnvironments;

  return { allowed: allowed === null || allowed.includes(environment), environment, variable };
};
