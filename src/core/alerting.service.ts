import { Inject, Injectable, OnModuleDestroy, OnModuleInit, Optional } from '@nestjs/common';
import { Subscription } from 'rxjs';
import {
  AlertingConfig,
  AlertingEvents,
  AlertingWebhook,
  NestLensConfig,
  NESTLENS_CONFIG,
} from '../nestlens.config';
import { Entry, EntryType } from '../types';
import { CollectorService } from './collector.service';
import { withoutRecording } from './unrecorded-calls';
import { InternalLogger } from './internal-logger';

const DEFAULT_EVENTS: EntryType[] = ['exception'];
const DEFAULT_THROTTLE_MS = 60_000;
const DEFAULT_TIMEOUT_MS = 5_000;

/**
 * The longest delay a timer can hold.
 *
 * Past it Node aborts after 1ms instead of after the configured wait, so a
 * `timeoutMs` written too large cancelled every delivery immediately and no
 * alert was ever sent.
 */
const MAX_TIMEOUT_MS = 2 ** 31 - 1;

/**
 * How many throttle keys are remembered at once.
 *
 * The map holds one entry per distinct alert seen inside the throttle window,
 * and nothing removed them: a destination configured for `request` events grew
 * it by one per request, forever. The cap and the sweep below are both here
 * because either alone leaves a hole — a sweep cannot run if the keys never
 * expire, and a cap alone would evict live keys under load.
 */
const MAX_THROTTLE_KEYS = 5_000;

/**
 * Whether a webhook is for this entry.
 *
 * `events` is a list of types, and the thing people actually want to be told
 * about is *failures* — which needs a list per type plus an entry filter that
 * knows the shape of each payload. An application reported reaching that at a
 * hundred lines of configuration. `'failures'` says it directly.
 *
 * A 4xx is not a failure here: a malformed query or a bad request is the
 * caller's mistake, and a webhook anyone with curl can ring is a pager anyone
 * with curl can ring.
 */
const announces = (events: AlertingEvents, entry: Entry): boolean => {
  if (events === 'failures') return isFailure(entry);

  return events.includes(entry.type);
};

const isFailure = (entry: Entry): boolean => {
  switch (entry.type) {
    case 'exception':
      // What the HTTP request it ended was answered with, or what a GraphQL
      // error stands for: an exception answered as the caller's mistake — a
      // `BadRequestException`, a resolver's `UnauthorizedException`, a missing
      // record the application's filter mapped to a 404 — is a 4xx like any
      // other.
      return (entry.payload.status ?? 500) >= 500;
    case 'graphql':
      return entry.payload.hasErrors === true && (entry.payload.statusCode ?? 500) >= 500;
    case 'request':
      return (entry.payload.statusCode ?? 0) >= 500;
    case 'job':
    case 'schedule':
    case 'mail':
    case 'notification':
      return entry.payload.status === 'failed';
    case 'log':
      return entry.payload.level === 'error' || entry.payload.level === 'fatal';
    default:
      return false;
  }
};

/**
 * The request a failure belongs to, for the entries that record one: an HTTP
 * route's `request` and the `exception` it ended in, a GraphQL operation's
 * `graphql` entry and an `exception` per error its resolvers threw, and an
 * `error` line logged while either ran — Nest's `ExceptionsHandler` logs every
 * 5xx it answers, and a catch-all filter usually does too, so with an
 * application logger NestLens records one paged a second time. They share
 * the request's id. A line logged by a request that otherwise succeeded is
 * the only failure that request has, and pages once.
 */
const RECORDS_A_REQUEST: ReadonlySet<EntryType> = new Set([
  'request',
  'graphql',
  'exception',
  'log',
]);

const failedRequestOf = (entry: Entry): string | undefined =>
  RECORDS_A_REQUEST.has(entry.type) ? entry.requestId : undefined;

/**
 * How long a failed request is remembered as announced. Its entries are
 * written a moment apart — an exception when it happens, a request or an
 * operation when the buffer is next flushed — so this only has to outlast
 * that.
 */
const FAILED_REQUEST_MEMORY_MS = 60_000;

/**
 * The most a message adds to a page. Telegram refuses a message over 4096
 * characters, so an unbounded one cost the alert itself; a line or two says
 * what failed, and the rest is on the dashboard.
 */
const MAX_DESCRIPTION = 500;

/** The first line of `text`, bounded to {@link MAX_DESCRIPTION}. */
const firstLine = (text: string | undefined): string => {
  const line = (text ?? '').split('\n', 1)[0].trim();
  return line.length > MAX_DESCRIPTION ? `${line.slice(0, MAX_DESCRIPTION - 1)}…` : line;
};

/** `text` bounded to {@link MAX_DESCRIPTION}. */
const bounded = (text: string): string =>
  text.length > MAX_DESCRIPTION ? `${text.slice(0, MAX_DESCRIPTION - 1)}…` : text;

/** Concise, safe summary of an entry used to build webhook payloads. */
interface AlertSummary {
  type: EntryType;
  title: string;
  description: string;
  id?: number;
  requestId?: string;
}

/**
 * A webhook as a log line may name it: its position and host, never its URL.
 *
 * Every chat webhook carries its credential in the URL — Telegram's bot token
 * sits in the path, Slack's and Discord's secrets are the path — and a delivery
 * failure used to log the URL whole. An application found its Telegram token
 * in its logs that way, on every alert that failed.
 */
const describeWebhook = (webhook: AlertingWebhook, index: number): string => {
  try {
    return `webhook #${index + 1} (${new URL(webhook.url).host})`;
  } catch {
    return `webhook #${index + 1}`;
  }
};

/**
 * Sends collected entries (exceptions by default) to Slack/Discord/generic
 * webhooks in real time. Subscribes to the collector's entry stream, so it
 * never blocks request handling; every delivery is fire-and-forget with a
 * timeout, per-destination throttling and full error isolation.
 */
@Injectable()
export class AlertingService implements OnModuleInit, OnModuleDestroy {
  private readonly logger = new InternalLogger(AlertingService.name);
  private readonly config?: AlertingConfig;
  private subscription?: Subscription;
  /** dedup key -> last sent timestamp (ms). */
  private readonly lastSent = new Map<string, number>();
  /** webhook and failed HTTP request -> when it was first announced (ms). */
  private readonly failedRequests = new Map<string, number>();

  constructor(
    private readonly collector: CollectorService,
    @Inject(NESTLENS_CONFIG)
    nestlensConfig: NestLensConfig,
    @Optional()
    @Inject('ALERTING_NOW')
    private readonly now: () => number = () => Date.now(),
  ) {
    this.config = nestlensConfig.alerting;
  }

  onModuleInit(): void {
    const webhooks = this.config?.webhooks ?? [];
    if (!this.config?.enabled || webhooks.length === 0) {
      return;
    }

    this.subscription = this.collector.entryStream$.subscribe((entry) => {
      // Isolated: an alerting failure must never disrupt collection.
      void this.dispatch(entry).catch((error) => {
        this.logger.warn(`Alert dispatch failed: ${String(error)}`);
      });
    });

    this.logger.log(`Alerting enabled for ${webhooks.length} webhook(s)`);
  }

  onModuleDestroy(): void {
    this.subscription?.unsubscribe();
  }

  private async dispatch(entry: Entry): Promise<void> {
    const webhooks = this.config?.webhooks ?? [];
    await Promise.all(
      webhooks
        .filter((webhook) => announces(webhook.events ?? DEFAULT_EVENTS, entry))
        .filter((webhook) => !this.isRequestAnnounced(webhook, webhooks.indexOf(webhook), entry))
        .filter((webhook) => !this.isThrottled(webhook, entry))
        .map((webhook) => this.send(webhook, webhooks.indexOf(webhook), entry)),
    );
  }

  /**
   * Whether `'failures'` has already announced the request this entry
   * records: one failed request is one failure, though its `request` and its
   * `exception` are both failures, and so is an operation two of whose
   * resolvers failed. Whichever arrives first is the one sent; an exception
   * usually does, and carries the message. Remembered before the throttle is
   * asked, so a request whose first failure the throttle held back is not
   * sent for its second.
   *
   * A list of types is left as written: one that names both asked for both.
   */
  private isRequestAnnounced(webhook: AlertingWebhook, index: number, entry: Entry): boolean {
    if (webhook.events !== 'failures') return false;
    const requestId = failedRequestOf(entry);
    if (requestId === undefined) return false;

    const key = `${index}:${requestId}`;
    const now = this.now();
    const first = this.failedRequests.get(key);
    if (first !== undefined && now - first < FAILED_REQUEST_MEMORY_MS) return true;

    this.forgetExpired(this.failedRequests, now, FAILED_REQUEST_MEMORY_MS);
    this.failedRequests.set(key, now);
    return false;
  }

  private isThrottled(webhook: AlertingWebhook, entry: Entry): boolean {
    const throttleMs = webhook.throttleMs ?? DEFAULT_THROTTLE_MS;
    if (throttleMs <= 0) return false;

    const key = `${webhook.url}::${this.dedupKey(entry)}`;
    const now = this.now();
    const last = this.lastSent.get(key);
    if (last !== undefined && now - last < throttleMs) {
      return true;
    }

    this.forgetExpired(this.lastSent, now, throttleMs);
    this.lastSent.set(key, now);
    return false;
  }

  /**
   * Drops keys whose window has closed — the throttle's, or a failed
   * request's.
   *
   * A key past its window can never throttle anything again — the next alert
   * carrying it is sent regardless — so keeping it costs memory and buys
   * nothing. Only swept once the map is large, since walking it on every alert
   * would cost more than the keys do.
   */
  private forgetExpired(keys: Map<string, number>, now: number, windowMs: number): void {
    if (keys.size < MAX_THROTTLE_KEYS) {
      return;
    }

    for (const [key, sentAt] of keys) {
      if (now - sentAt >= windowMs) {
        keys.delete(key);
      }
    }

    // Still full: every key is live, which means more distinct alerts are in
    // flight than the throttle can track. Drop the oldest rather than grow —
    // insertion order is age order, since a key is re-inserted when it is set.
    while (keys.size >= MAX_THROTTLE_KEYS) {
      const oldest = keys.keys().next();
      if (oldest.done) break;
      keys.delete(oldest.value);
    }
  }

  /**
   * What makes two alerts "the same alert" for throttling.
   *
   * It has to describe what happened, not which entry it was. Keyed on
   * `entry.id` — which is unique by construction — every alert got a key of
   * its own, so a throttle of sixty seconds threw away nothing: a destination
   * configured for `request` events received one delivery per request.
   * Measured: 200 identical requests, 200 webhook calls, 201 keys retained.
   *
   * `familyHash` is exactly this idea and is already computed for the types
   * that have one, so it is used where it exists.
   */
  private dedupKey(entry: Entry): string {
    if (entry.familyHash) {
      return `${entry.type}:${entry.familyHash}`;
    }

    if (entry.type === 'exception') {
      const payload = entry.payload as { name?: string; message?: string };
      return `exception:${payload.name ?? ''}:${payload.message ?? ''}`;
    }

    if (entry.type === 'request') {
      const payload = entry.payload as {
        method?: string;
        path?: string;
        statusCode?: number;
      };
      // The route and its outcome. Two failures of the same endpoint are one
      // thing worth being told about; two hundred are still one thing.
      return `request:${payload.method ?? ''}:${payload.path ?? ''}:${payload.statusCode ?? ''}`;
    }

    // Nothing better to go on. Throttling by type is coarse, and coarse is the
    // right direction: the alternative was not throttling at all.
    return `${entry.type}`;
  }

  private async send(webhook: AlertingWebhook, index: number, entry: Entry): Promise<void> {
    const summary = this.summarize(entry);
    const body = this.formatPayload(webhook.type ?? 'generic', summary, entry);
    const timeoutMs = Math.min(this.config?.timeoutMs ?? DEFAULT_TIMEOUT_MS, MAX_TIMEOUT_MS);

    const controller = new AbortController();
    const timer = setTimeout(() => controller.abort(), timeoutMs);
    try {
      // NestLens's own delivery, not a call of the application's.
      const response = await withoutRecording(() =>
        fetch(webhook.url, {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify(body),
          signal: controller.signal,
        }),
      );
      if (!response.ok) {
        this.logger.warn(`${describeWebhook(webhook, index)} responded ${response.status}`);
      }
    } catch (error) {
      const name = describeWebhook(webhook, index);
      this.logger.warn(`${name} delivery error: ${String(error).split(webhook.url).join(name)}`);
    } finally {
      clearTimeout(timer);
    }
  }

  private summarize(entry: Entry): AlertSummary {
    if (entry.type === 'exception') {
      const payload = entry.payload as {
        name?: string;
        message?: string;
        request?: { method?: string; url?: string };
        origin?: { type?: string; pattern?: string; transport?: string };
      };
      // Where it was thrown: the route, or the message or gateway event.
      const route = payload.request?.url
        ? ` (${payload.request.method ?? 'GET'} ${payload.request.url})`
        : payload.origin?.pattern
          ? ` (${payload.origin.transport ?? payload.origin.type ?? 'message'} ${payload.origin.pattern})`
          : '';
      return {
        type: entry.type,
        title: payload.name ?? 'Exception',
        description: `${bounded(payload.message ?? '')}${route}`.trim(),
        id: entry.id,
        requestId: entry.requestId,
      };
    }

    // A request's one page is whichever of its entries arrives first, and the
    // line Nest's ExceptionsHandler logs usually arrives before the exception,
    // which is written once the answer is out. Each says what failed. The
    // message is the masked one, its first line: Nest logs the stack there.
    if (entry.type === 'log') {
      const { level, context, message } = entry.payload;
      return {
        type: entry.type,
        title: `${level.toUpperCase()} log${context ? ` (${context})` : ''}`,
        description: firstLine(message),
        id: entry.id,
        requestId: entry.requestId,
      };
    }

    if (entry.type === 'request') {
      const { method, path, url, statusCode } = entry.payload;
      return {
        type: entry.type,
        title: 'Request failed',
        description: bounded(`${method ?? ''} ${path ?? url ?? ''} → ${statusCode ?? ''}`.trim()),
        id: entry.id,
        requestId: entry.requestId,
      };
    }

    if (entry.type === 'graphql') {
      const { operationType, operationName, statusCode, errors } = entry.payload;
      const operation = [operationType, operationName].filter(Boolean).join(' ');
      return {
        type: entry.type,
        title: 'GraphQL operation failed',
        description: [
          `${operation || 'operation'} → ${statusCode ?? ''}`.trim(),
          firstLine(errors?.[0]?.message),
        ]
          .filter(Boolean)
          .join('\n'),
        id: entry.id,
        requestId: entry.requestId,
      };
    }

    return {
      type: entry.type,
      title: `New ${entry.type} entry`,
      description: '',
      id: entry.id,
      requestId: entry.requestId,
    };
  }

  private formatPayload(
    type: NonNullable<AlertingWebhook['type']>,
    summary: AlertSummary,
    entry: Entry,
  ): object {
    const text = `🔭 *NestLens* — ${summary.title}${
      summary.description ? `\n${summary.description}` : ''
    }`;

    switch (type) {
      case 'slack':
        return { text };
      case 'discord':
        return { content: text };
      case 'generic':
      default:
        return {
          event: entry.type,
          entry: {
            id: entry.id,
            type: entry.type,
            requestId: entry.requestId,
            title: summary.title,
            description: summary.description,
          },
        };
    }
  }
}
