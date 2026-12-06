/**
 * A subscription's `ip` and `userAgent` are hidden wherever the GraphQL
 * watcher's own `sensitiveHeaders` hides the header they were read from, as an
 * operation's are. The connection keeps them, so every entry the subscription
 * records — its start, each message, an error, its end — carries what the
 * connection was opened with.
 */
import { describe, it, expect } from 'vitest';
import { CollectorService } from '../../../core/collector.service';
import { GraphQLPayload } from '../../../types';
import { SubscriptionTracker } from '../../../watchers/graphql/subscription/subscription.tracker';
import { resolveGraphQLConfig } from '../../../watchers/graphql/types';

const ADDRESS = '203.0.113.7';
const CLIENT = 'test-client/1.0';

const recordedUnder = async (sensitiveHeaders: string[]): Promise<GraphQLPayload[]> => {
  const recorded: GraphQLPayload[] = [];
  const record = async (_type: string, payload: GraphQLPayload): Promise<null> => {
    recorded.push(payload);
    return null;
  };
  const tracker = new SubscriptionTracker(
    { collect: record, collectImmediate: record } as unknown as CollectorService,
    resolveGraphQLConfig({
      sensitiveHeaders,
      subscriptions: { enabled: true, trackMessages: true },
    } as never),
  );

  tracker.handleConnection('c1', ADDRESS, CLIENT, 'graphql-ws');
  for (const id of ['s1', 's2']) {
    await tracker.handleStart({
      connectionId: 'c1',
      subscriptionId: id,
      query: 'subscription { orderUpdated { id } }',
      event: 'start',
    } as never);
  }
  await tracker.handleData({
    connectionId: 'c1',
    subscriptionId: 's1',
    event: 'data',
    data: { orderUpdated: { id: 1 } },
  } as never);
  await tracker.handleError({
    connectionId: 'c1',
    subscriptionId: 's1',
    event: 'error',
    error: new Error('boom'),
  } as never);
  await tracker.handleComplete({
    connectionId: 'c1',
    subscriptionId: 's2',
    event: 'complete',
  } as never);

  return recorded;
};

const events = (recorded: GraphQLPayload[]): string[] =>
  [...new Set(recorded.map((entry) => entry.subscriptionEvent ?? ''))].sort();

describe("a subscription's address and client", () => {
  it("are masked on every entry when the watcher's sensitiveHeaders hides their headers", async () => {
    const recorded = await recordedUnder(['user-agent', 'X-Forwarded-For']);

    expect(events(recorded)).toEqual(['complete', 'data', 'error', 'start']);
    for (const entry of recorded) {
      expect([entry.subscriptionEvent, entry.ip, entry.userAgent]).toEqual([
        entry.subscriptionEvent,
        '***REDACTED***',
        '***REDACTED***',
      ]);
    }
  });

  it('are each masked only under their own header', async () => {
    const [agent] = await recordedUnder(['user-agent']);
    const [address] = await recordedUnder(['forwarded']);

    expect([agent?.ip, agent?.userAgent]).toEqual([ADDRESS, '***REDACTED***']);
    expect([address?.ip, address?.userAgent]).toEqual(['***REDACTED***', CLIENT]);
  });

  it('are kept by default', async () => {
    const recorded = await recordedUnder([]);

    expect(recorded.length).toBeGreaterThan(0);
    for (const entry of recorded) {
      expect([entry.ip, entry.userAgent]).toEqual([ADDRESS, CLIENT]);
    }
  });
});
