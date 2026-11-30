import { ExceptionEntry, GraphQLEntry } from '../types';

/**
 * The rule `failures-only` keeps exceptions and GraphQL operations by, and a
 * `'failures'` webhook pages by: one rule, so what is kept and what pages
 * cannot drift apart.
 *
 * An exception carries the status its request was answered with, or the one
 * a resolver's error stands for, and is absent outside a request, where
 * nothing answered and it is a failure by construction. Below 500 it is the
 * caller's mistake — a `BadRequestException`, a resolver refusing a session —
 * and a webhook anyone with curl can ring is a pager anyone with curl can
 * ring.
 */
export const exceptionIsFailure = (entry: ExceptionEntry): boolean =>
  (entry.payload.status ?? 500) >= 500;

/** A GraphQL operation is answered 200 whatever its fields did: a failure with errors and a 5xx. */
export const operationIsFailure = (entry: GraphQLEntry): boolean =>
  entry.payload.hasErrors === true && (entry.payload.statusCode ?? 500) >= 500;
