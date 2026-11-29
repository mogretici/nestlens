/**
 * A subscription that fails after it started is recorded with the status its
 * error carries, not always 500.
 *
 * Measured on a production deployment (Apollo, graphql-ws): a stream whose
 * source threw a 4xx-class error — a GraphQLError with `extensions.code`
 * `FORBIDDEN`, a Nest `ForbiddenException` — was recorded as 500, so the
 * client's refusal read as a server failure, and `failures-only` and the
 * failures webhook treated it as one. A query or a mutation takes its status
 * from the response; a stream has none once it is running, so the error says.
 */
import { describe, it, expect } from 'vitest';
import { ForbiddenException, UnauthorizedException } from '@nestjs/common';
import { GraphQLError } from 'graphql';
import { CollectorService } from '../../../core/collector.service';
import { GraphQLPayload } from '../../../types';
import { SubscriptionTracker } from '../../../watchers/graphql/subscription/subscription.tracker';
import { resolveGraphQLConfig } from '../../../watchers/graphql/types';

const failWith = async (error: Error): Promise<GraphQLPayload> => {
  const recorded: GraphQLPayload[] = [];
  const collector = {
    collect: async (_type: string, payload: GraphQLPayload) => void recorded.push(payload),
    collectImmediate: async (_type: string, payload: GraphQLPayload) => {
      recorded.push(payload);
      return null;
    },
  } as unknown as CollectorService;
  const tracker = new SubscriptionTracker(
    collector,
    resolveGraphQLConfig({ subscriptions: { enabled: true } } as never),
  );

  tracker.handleConnection('c1', '127.0.0.1', 'test-client', 'graphql-ws');
  await tracker.handleStart({
    connectionId: 'c1',
    subscriptionId: 's1',
    query: 'subscription { orderUpdated { id } }',
    event: 'start',
  } as never);
  await tracker.handleError({
    connectionId: 'c1',
    subscriptionId: 's1',
    event: 'error',
    error,
  } as never);

  const failed = recorded.find((entry) => entry.subscriptionEvent === 'error');
  if (!failed) throw new Error('no error entry');
  return failed;
};

describe('a subscription that fails after it started', () => {
  it.each([
    ['BAD_USER_INPUT', 400],
    ['GRAPHQL_VALIDATION_FAILED', 400],
    ['UNAUTHENTICATED', 401],
    ['FORBIDDEN', 403],
    ['NOT_FOUND', 404],
    ['INTERNAL_SERVER_ERROR', 500],
  ])('takes %s as %d', async (code, status) => {
    const entry = await failWith(new GraphQLError('refused', { extensions: { code } }));

    expect(entry.statusCode).toBe(status);
    expect(entry.errors).toEqual([
      expect.objectContaining({ message: 'refused', extensions: { code } }),
    ]);
  });

  it('takes extensions.http.status when the error names one', async () => {
    const entry = await failWith(
      new GraphQLError('too many', { extensions: { code: 'RATE_LIMITED', http: { status: 429 } } }),
    );

    expect(entry.statusCode).toBe(429);
  });

  it.each([
    [new ForbiddenException('not yours'), 403],
    [new UnauthorizedException(), 401],
  ])('takes a Nest HttpException at its status: %s', async (error, status) => {
    expect((await failWith(error)).statusCode).toBe(status);
  });

  it('keeps 500 for an error that says nothing', async () => {
    expect((await failWith(new Error('the broker went away'))).statusCode).toBe(500);
  });
});
