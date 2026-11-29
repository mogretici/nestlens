/**
 * Subscription Tracker
 *
 * Tracks GraphQL subscription lifecycle events and messages.
 */

import { describeThrown } from '../../thrown-value';
import { v4 as uuidv4 } from 'uuid';

import { CollectorService } from '../../../core/collector.service';
import { GraphQLPayload } from '../../../types';
import { ResolvedGraphQLConfig, ResolvedSubscriptionConfig } from '../types';
import { hashQuery, truncateQuery } from '../utils/query-parser';
import { sanitizeVariables, sanitizeResponse } from '../utils/variable-sanitizer';
import { ConnectionStore, createConnectionStore } from './connection.store';
import { InternalLogger } from '../../../core/internal-logger';

/**
 * Subscription metrics for verification
 */
export interface SubscriptionMetrics {
  totalConnections: number;
  totalDisconnections: number;
  totalSubscriptions: number;
  totalMessages: number;
  totalErrors: number;
  totalCompletes: number;
  byProtocol: {
    'graphql-ws': number;
    'subscriptions-transport-ws': number;
    mercurius: number;
    unknown: number;
  };
  byTransportMode: {
    gateway: number;
    adapter: number;
  };
}

/**
 * Subscription event types
 */
export type SubscriptionEvent = 'start' | 'data' | 'error' | 'complete';

/**
 * Subscription lifecycle event
 */
export interface SubscriptionLifecycleEvent {
  connectionId: string;
  subscriptionId: string;
  event: SubscriptionEvent;
  query?: string;
  operationName?: string;
  variables?: Record<string, unknown>;
  data?: unknown;
  error?: Error;
  /** Source protocol */
  protocol?: 'graphql-ws' | 'subscriptions-transport-ws' | 'mercurius';
  /** Transport mode used to capture this event */
  transportMode?: 'gateway' | 'adapter';
}

/** The GraphQL error code an error carries in `extensions.code`, if any. */
const errorCode = (error: unknown): string | undefined => {
  const code = (error as { extensions?: { code?: unknown } } | undefined)?.extensions?.code;
  return typeof code === 'string' && code !== '' ? code : undefined;
};

/** The statuses Apollo answers its own error codes with. */
const CODE_STATUS: Record<string, number> = {
  GRAPHQL_PARSE_FAILED: 400,
  GRAPHQL_VALIDATION_FAILED: 400,
  BAD_USER_INPUT: 400,
  BAD_REQUEST: 400,
  PERSISTED_QUERY_NOT_FOUND: 400,
  PERSISTED_QUERY_NOT_SUPPORTED: 400,
  OPERATION_RESOLUTION_FAILURE: 400,
  UNAUTHENTICATED: 401,
  FORBIDDEN: 403,
  NOT_FOUND: 404,
  INTERNAL_SERVER_ERROR: 500,
};

const isStatus = (value: unknown): value is number =>
  typeof value === 'number' && Number.isInteger(value) && value >= 400 && value <= 599;

/**
 * The status a subscription that failed after it started is recorded with.
 *
 * A query or a mutation takes its status from the response. A stream that is
 * already running has no response to read, and every failure of one was
 * recorded as 500 — a client's refusal (`FORBIDDEN`, an expired token) read
 * as a server failure, and was kept by `failures-only` and posted to the
 * failures webhook as one. The error says which it was: `extensions.http.status`
 * where it names one, an HttpException's status, then its `extensions.code`,
 * and 500 when it carries nothing.
 */
export const subscriptionErrorStatus = (error: unknown): number => {
  const extensions = (error as { extensions?: { http?: { status?: unknown } } } | undefined)
    ?.extensions;
  if (isStatus(extensions?.http?.status)) return extensions.http.status;

  const thrown = describeThrown(error);
  if (isStatus(thrown.status)) return thrown.status;

  const code = errorCode(error);
  return (code && CODE_STATUS[code]) || 500;
};

/**
 * Subscription Tracker
 *
 * Manages subscription lifecycle tracking and message collection.
 */
export class SubscriptionTracker {
  private readonly logger = new InternalLogger('GraphQLSubscriptions');
  private connectionStore: ConnectionStore;
  private config: ResolvedSubscriptionConfig;
  private graphqlConfig: ResolvedGraphQLConfig;
  private collector: CollectorService;

  /** Metrics for verification and debugging */
  private metrics: SubscriptionMetrics = {
    totalConnections: 0,
    totalDisconnections: 0,
    totalSubscriptions: 0,
    totalMessages: 0,
    totalErrors: 0,
    totalCompletes: 0,
    byProtocol: {
      'graphql-ws': 0,
      'subscriptions-transport-ws': 0,
      mercurius: 0,
      unknown: 0,
    },
    byTransportMode: {
      gateway: 0,
      adapter: 0,
    },
  };

  constructor(collector: CollectorService, config: ResolvedGraphQLConfig) {
    this.collector = collector;
    this.graphqlConfig = config;
    this.config = config.subscriptions;
    this.connectionStore = createConnectionStore();

    if (this.config.debug) {
      this.logger.log(`Subscription tracking initialized (mode: ${this.config.transportMode})`);
    }
  }

  /**
   * Get current metrics for verification
   */
  getMetrics(): SubscriptionMetrics {
    return { ...this.metrics };
  }

  /**
   * Log debug message if debug mode is enabled
   */
  private debugLog(message: string, context?: Record<string, unknown>): void {
    if (this.config.debug) {
      this.logger.debug(message, context ? JSON.stringify(context) : undefined);
    }
  }

  /**
   * Check if subscription tracking is enabled
   */
  isEnabled(): boolean {
    return this.config.enabled;
  }

  /**
   * Handle a new WebSocket connection
   */
  handleConnection(
    connectionId: string,
    ip?: string,
    userAgent?: string,
    protocol?: 'graphql-ws' | 'subscriptions-transport-ws' | 'mercurius',
    transportMode?: 'gateway' | 'adapter',
  ): void {
    if (!this.config.enabled || !this.config.trackConnectionEvents) {
      return;
    }

    this.metrics.totalConnections++;

    // Track by protocol
    const proto = protocol ?? 'unknown';
    if (proto in this.metrics.byProtocol) {
      this.metrics.byProtocol[proto as keyof typeof this.metrics.byProtocol]++;
    }

    // Track by transport mode
    if (transportMode) {
      this.metrics.byTransportMode[transportMode]++;
    }

    this.debugLog('WS connection opened', {
      connectionId,
      ip,
      protocol: proto,
      transportMode,
    });

    this.connectionStore.addConnection(connectionId, ip, userAgent);
  }

  /**
   * Handle WebSocket disconnection
   */
  async handleDisconnection(connectionId: string): Promise<void> {
    if (!this.config.enabled) {
      return;
    }

    this.metrics.totalDisconnections++;

    const connection = this.connectionStore.getConnection(connectionId);

    if (!connection) {
      return;
    }

    this.debugLog('WS connection closed', {
      connectionId,
      activeSubscriptions: connection.activeSubscriptions.size,
    });

    /*
     * Completed while the connection is still in the store.
     *
     * It used to be removed first, and `handleComplete` begins by removing the
     * subscription from that connection — which was no longer there, so it
     * returned before recording anything. A client closing its socket is how a
     * subscription ordinarily ends, so every one of them stayed open on the
     * page forever, and the buffer holding its messages was never emptied.
     *
     * Iterated over a copy, because completing a subscription removes it from
     * the map being walked.
     */
    for (const subscription of [...connection.activeSubscriptions.values()]) {
      await this.handleComplete({
        connectionId,
        subscriptionId: subscription.subscriptionId,
        event: 'complete',
      });
    }

    this.connectionStore.removeConnection(connectionId);
  }

  /**
   * Handle subscription start
   */
  async handleStart(event: SubscriptionLifecycleEvent): Promise<string> {
    if (!this.config.enabled) {
      return event.subscriptionId;
    }

    this.metrics.totalSubscriptions++;

    this.debugLog('Subscription started', {
      connectionId: event.connectionId,
      subscriptionId: event.subscriptionId,
      operationName: event.operationName,
      protocol: event.protocol,
      transportMode: event.transportMode,
    });

    const requestId = uuidv4();

    // Add to connection store
    this.connectionStore.addSubscription(
      event.connectionId,
      event.subscriptionId,
      event.query || '',
      event.operationName,
      event.variables,
      requestId,
    );

    // Collect start event
    const connection = this.connectionStore.getConnection(event.connectionId);

    const payload: GraphQLPayload = {
      operationName: event.operationName,
      operationType: 'subscription',
      query: truncateQuery(event.query || '', this.graphqlConfig.maxQuerySize),
      queryHash: hashQuery(event.query || ''),
      variables: this.graphqlConfig.captureVariables
        ? sanitizeVariables(
            event.variables,
            this.graphqlConfig.sensitiveVariables,
            this.graphqlConfig.maskReplacement,
          )
        : undefined,
      duration: 0,
      statusCode: 200,
      hasErrors: false,
      subscriptionId: event.subscriptionId,
      subscriptionEvent: 'start',
      ip: connection?.ip,
      userAgent: connection?.userAgent,
    };

    await this.collector.collect('graphql', payload, requestId);

    return requestId;
  }

  /**
   * Handle subscription data message
   */
  async handleData(event: SubscriptionLifecycleEvent): Promise<void> {
    if (!this.config.enabled || !this.config.trackMessages) {
      return;
    }

    this.metrics.totalMessages++;

    const subscription = this.connectionStore.getSubscription(
      event.connectionId,
      event.subscriptionId,
    );

    if (!subscription) {
      return;
    }

    this.debugLog('Subscription data received', {
      connectionId: event.connectionId,
      subscriptionId: event.subscriptionId,
      messageCount: subscription.messageCount + 1,
    });

    // Increment message count
    this.connectionStore.incrementMessageCount(event.connectionId, event.subscriptionId);

    // Check message limit
    if (subscription.messageCount > this.config.maxTrackedMessages) {
      return;
    }

    // Collect data event
    const connection = this.connectionStore.getConnection(event.connectionId);

    const payload: GraphQLPayload = {
      operationName: subscription.operationName,
      operationType: 'subscription',
      query: truncateQuery(subscription.query, this.graphqlConfig.maxQuerySize),
      queryHash: hashQuery(subscription.query),
      duration: Date.now() - subscription.startedAt.getTime(),
      statusCode: 200,
      hasErrors: false,
      subscriptionId: event.subscriptionId,
      subscriptionEvent: 'data',
      messageCount: subscription.messageCount,
      responseData: this.config.captureMessageData
        ? sanitizeResponse(
            event.data,
            this.graphqlConfig.sensitiveVariables,
            this.graphqlConfig.maxResponseSize,
            this.graphqlConfig.maskReplacement,
          )
        : undefined,
      ip: connection?.ip,
      userAgent: connection?.userAgent,
    };

    await this.collector.collect('graphql', payload, subscription.requestId);
  }

  /**
   * Handle subscription error
   */
  async handleError(event: SubscriptionLifecycleEvent): Promise<void> {
    if (!this.config.enabled) {
      return;
    }

    this.metrics.totalErrors++;

    /*
     * Taken out of the connection before anything is awaited.
     *
     * An error ends a subscription, and `handleComplete` removes it first for
     * the same reason. Reading it here and removing it only after the entry
     * had been written left it listed as active across an await — long enough
     * for the disconnection that follows an error to find it and report a
     * second ending for one stream.
     */
    const subscription = this.connectionStore.removeSubscription(
      event.connectionId,
      event.subscriptionId,
    );

    if (!subscription) {
      return;
    }

    this.debugLog('Subscription error', {
      connectionId: event.connectionId,
      subscriptionId: event.subscriptionId,
      error: event.error?.message,
    });

    const connection = this.connectionStore.getConnection(event.connectionId);
    const duration = Date.now() - subscription.startedAt.getTime();

    const payload: GraphQLPayload = {
      operationName: subscription.operationName,
      operationType: 'subscription',
      query: truncateQuery(subscription.query, this.graphqlConfig.maxQuerySize),
      queryHash: hashQuery(subscription.query),
      duration,
      statusCode: subscriptionErrorStatus(event.error),
      hasErrors: true,
      errors: event.error
        ? [
            {
              message: event.error.message,
              ...(errorCode(event.error) ? { extensions: { code: errorCode(event.error) } } : {}),
            },
          ]
        : undefined,
      subscriptionId: event.subscriptionId,
      subscriptionEvent: 'error',
      messageCount: subscription.messageCount,
      subscriptionDuration: duration,
      ip: connection?.ip,
      userAgent: connection?.userAgent,
    };

    // Use immediate collection for errors
    await this.collector.collectImmediate('graphql', payload, subscription.requestId);
  }

  /**
   * Handle subscription complete
   */
  async handleComplete(event: SubscriptionLifecycleEvent): Promise<void> {
    if (!this.config.enabled) {
      return;
    }

    this.metrics.totalCompletes++;

    const subscription = this.connectionStore.removeSubscription(
      event.connectionId,
      event.subscriptionId,
    );

    if (!subscription) {
      return;
    }

    this.debugLog('Subscription completed', {
      connectionId: event.connectionId,
      subscriptionId: event.subscriptionId,
      messageCount: subscription.messageCount,
      duration: Date.now() - subscription.startedAt.getTime(),
    });

    const connection = this.connectionStore.getConnection(event.connectionId);
    const duration = Date.now() - subscription.startedAt.getTime();

    const payload: GraphQLPayload = {
      operationName: subscription.operationName,
      operationType: 'subscription',
      query: truncateQuery(subscription.query, this.graphqlConfig.maxQuerySize),
      queryHash: hashQuery(subscription.query),
      duration,
      statusCode: 200,
      hasErrors: false,
      subscriptionId: event.subscriptionId,
      subscriptionEvent: 'complete',
      messageCount: subscription.messageCount,
      subscriptionDuration: duration,
      ip: connection?.ip,
      userAgent: connection?.userAgent,
    };

    await this.collector.collect('graphql', payload, subscription.requestId);
  }

  /**
   * Get connection store statistics
   */
  getStats(): {
    totalConnections: number;
    totalSubscriptions: number;
    oldestConnection: Date | null;
    newestConnection: Date | null;
  } {
    return this.connectionStore.getStats();
  }

  /**
   * Clear all tracked data
   */
  clear(): void {
    this.connectionStore.clear();
  }

  /**
   * Get the connection store (for testing)
   */
  getConnectionStore(): ConnectionStore {
    return this.connectionStore;
  }
}

/**
 * Create a subscription tracker
 */
export function createSubscriptionTracker(
  collector: CollectorService,
  config: ResolvedGraphQLConfig,
): SubscriptionTracker {
  return new SubscriptionTracker(collector, config);
}
