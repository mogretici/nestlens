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
  const variable = config.authorization?.environmentVariable || 'NODE_ENV';
  const environment = process.env[variable] || 'development';
  const allowed =
    allowedEnvironments === undefined ? DEFAULT_ACTION_ENVIRONMENTS : allowedEnvironments;

  return { allowed: allowed === null || allowed.includes(environment), environment, variable };
};
