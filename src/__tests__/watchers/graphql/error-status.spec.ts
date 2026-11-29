/**
 * The status a GraphQL error stands for, read from the error and from what
 * the resolver threw.
 *
 * One function for the subscription tracker and for the exception entry a
 * resolver's error is recorded as: a refusal is a 4xx wherever it is read.
 */
import { describe, it, expect } from 'vitest';
import { ForbiddenException, UnauthorizedException } from '@nestjs/common';
import { GraphQLError } from 'graphql';
import { graphqlErrorStatus } from '../../../watchers/graphql/utils/error-status';

const located = (originalError: Error, extensions?: Record<string, unknown>): GraphQLError =>
  new GraphQLError(originalError.message, { originalError, extensions });

describe('graphqlErrorStatus', () => {
  it.each([
    [
      'a status the error names',
      new GraphQLError('x', { extensions: { http: { status: 429 } } }),
      429,
    ],
    ['an HttpException thrown by the resolver', located(new UnauthorizedException()), 401],
    ['an Apollo code', new GraphQLError('x', { extensions: { code: 'FORBIDDEN' } }), 403],
    ['bad input', new GraphQLError('x', { extensions: { code: 'BAD_USER_INPUT' } }), 400],
    ['a TypeError', located(new TypeError('boom')), 500],
    ['an error saying nothing', new Error('boom'), 500],
  ])('%s', (_case, error, status) => {
    expect(graphqlErrorStatus(error)).toBe(status);
  });

  it('reads what the resolver threw when the server keeps it apart from the error', () => {
    // Mercurius formats its errors before any hook sees them; the adapter keeps
    // the thrown value by field path and hands it over.
    expect(graphqlErrorStatus({ message: 'Forbidden' }, new ForbiddenException())).toBe(403);
  });

  it('prefers the status the error names over the one the thrown value carries', () => {
    const error = new GraphQLError('x', {
      originalError: new UnauthorizedException(),
      extensions: { http: { status: 503 } },
    });

    expect(graphqlErrorStatus(error)).toBe(503);
  });
});
