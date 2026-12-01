import { Inject, Injectable, OnModuleDestroy, OnModuleInit, Optional } from '@nestjs/common';
import { ModuleRef } from '@nestjs/core';
import { CollectorService } from '../core/collector.service';
import { attachHosts } from './host-token';
import { wrapMethodPreservingShape } from './wrap-method';
import { NotificationWatcherConfig, NestLensConfig, NESTLENS_CONFIG } from '../nestlens.config';
import { NotificationEntry } from '../types';
import { resolveWatcherConfig } from './watcher-config';
import { ReportsWatcherStatus, WatcherStatus, hostWatcherStatus } from './watcher-status';
import { capturePayload } from './capture-payload';
import { notCaptured } from './not-captured';
import { InternalLogger } from '../core/internal-logger';

type NotificationMethod = (...args: unknown[]) => unknown;

/**
 * Token for injecting notification service
 */
export const NESTLENS_NOTIFICATION_SERVICE = Symbol('NESTLENS_NOTIFICATION_SERVICE');

/**
 * NotificationWatcher tracks notification sending across multiple channels
 * (email, sms, push, socket, webhook) while masking sensitive recipient information.
 */
@Injectable()
export class NotificationWatcher implements OnModuleInit, OnModuleDestroy, ReportsWatcherStatus {
  private readonly logger = new InternalLogger(NotificationWatcher.name);
  private readonly config: NotificationWatcherConfig;
  /** A watcher for each further host provided under the same token. */
  private siblings: NotificationWatcher[] = [];
  /** Gives back the hosts this watcher took; nothing, if it took none. */
  private releaseHosts: () => void = () => undefined;
  private originalMethods?: Map<string, NotificationMethod>;

  constructor(
    private readonly collector: CollectorService,
    @Inject(NESTLENS_CONFIG)
    private readonly nestlensConfig: NestLensConfig,
    @Optional()
    @Inject(NESTLENS_NOTIFICATION_SERVICE)
    private notificationService?: unknown,
    @Optional()
    private readonly moduleRef?: ModuleRef,
  ) {
    const watcherConfig = nestlensConfig.watchers?.notification;
    this.config = resolveWatcherConfig(watcherConfig);
  }

  onModuleInit() {
    if (!this.config.enabled) {
      return;
    }

    const attached = attachHosts({
      injected: this.notificationService,
      moduleRef: this.moduleRef,
      token: NESTLENS_NOTIFICATION_SERVICE,
      logger: this.logger,
      watcher: 'NotificationWatcher',
      sibling: (host) =>
        new NotificationWatcher(this.collector, this.nestlensConfig, host as never),
    });
    this.notificationService = attached.host as typeof this.notificationService;
    this.siblings = attached.siblings;
    this.releaseHosts = attached.release;

    // Check if notification service was provided
    if (!this.notificationService) {
      this.logger.debug(
        'NotificationWatcher: No notification service found. ' +
          'To enable notification tracking, inject your notification service with the NESTLENS_NOTIFICATION_SERVICE token.',
      );
      return;
    }

    this.setupInterceptors();
  }

  watcherStatus(): WatcherStatus {
    return hostWatcherStatus({
      enabled: this.config.enabled === true,
      page: 'watchers/notification',
      section: 'provide-notification-service',
      recording: this.isRecording()
        ? 'Recording the notification service provided under NESTLENS_NOTIFICATION_SERVICE.'
        : undefined,
      unusable: this.notificationService
        ? 'The object provided under NESTLENS_NOTIFICATION_SERVICE has none of send, sendEmail, sendSms, sendPush, sendSocket or sendWebhook.'
        : undefined,
      missing: 'No notification service is provided under NESTLENS_NOTIFICATION_SERVICE.',
    });
  }

  private isRecording(): boolean {
    return (
      (this.originalMethods?.size ?? 0) > 0 ||
      this.siblings.some((sibling) => sibling.isRecording())
    );
  }

  private setupInterceptors(): void {
    if (!this.notificationService) return;

    this.originalMethods = new Map();

    // Common notification methods to track
    const methodsToTrack = [
      { name: 'sendEmail', type: 'email' as const },
      { name: 'sendSms', type: 'sms' as const },
      { name: 'sendPush', type: 'push' as const },
      { name: 'sendSocket', type: 'socket' as const },
      { name: 'sendWebhook', type: 'webhook' as const },
      { name: 'send', type: 'email' as const }, // Generic send method
    ];

    // The service is user-supplied and its methods are looked up by name, so
    // the shape is checked at runtime rather than declared.
    const service = this.notificationService as Record<string, unknown> | undefined;
    if (!service) return;

    for (const { name, type } of methodsToTrack) {
      const existing = service[name];

      if (typeof existing !== 'function') {
        continue;
      }

      // What was there, and a bound copy to call through. See the same note in
      // `redis.watcher.ts`: storing the bound one meant `destroy` put back
      // something the application never wrote.
      const original = existing as NotificationMethod;
      this.originalMethods.set(name, original);

      // Wrap the method
      service[name] = this.wrapNotificationMethod(name, type, original.bind(service));
    }

    this.logger.log('Notification interceptors installed');
  }

  /**
   * Puts back what it replaced.
   *
   * The wrappers live on an object the application owns and keeps, so closing
   * the module has to give it back. Otherwise the host goes on calling through
   * a watcher whose collector is gone — and where a process builds the module
   * more than once against the same object, as tests and `nest start --hmr` do,
   * each round wraps the last: one call, one entry per layer.
   */
  onModuleDestroy(): void {
    for (const sibling of this.siblings) sibling.onModuleDestroy();
    this.siblings = [];
    this.releaseHosts();
    this.releaseHosts = () => undefined;

    const service = this.notificationService as Record<string, unknown> | undefined;
    if (!service || !this.originalMethods) {
      return;
    }

    for (const [name, original] of this.originalMethods) {
      service[name] = original;
    }
    this.originalMethods = undefined;
  }

  private wrapNotificationMethod(
    methodName: string,
    notificationType: 'email' | 'sms' | 'push' | 'socket' | 'webhook',
    originalMethod: NotificationMethod,
  ): NotificationMethod {
    // Wrapped without changing what a caller gets back: written `async`, this
    // turned a service whose send is synchronous into one that returns a
    // promise, and the notification services applications write are their own.
    return wrapMethodPreservingShape(originalMethod, ({ args, error, durationMs }) => {
      const notificationData = this.extractNotificationData(args);

      this.collectEntry(
        notificationType,
        notificationData.recipient,
        notificationData.title,
        notificationData.message,
        notificationData.metadata,
        error ? 'failed' : 'sent',
        durationMs,
        error ? (error instanceof Error ? error.message : String(error)) : undefined,
      );
    });
  }

  /**
   * Extract notification data from method arguments.
   * This handles various common notification service patterns.
   */
  private extractNotificationData(args: unknown[]): {
    recipient: string | string[];
    title?: string;
    message?: string;
    metadata?: Record<string, unknown>;
  } {
    if (args.length === 0) {
      return { recipient: 'unknown' };
    }

    // Handle object-based API: sendEmail({ to: '...', subject: '...', body: '...' })
    if (typeof args[0] === 'object' && args[0] !== null) {
      const data = args[0] as Record<string, unknown>;
      return {
        recipient: (data.to ||
          data.recipient ||
          data.recipients ||
          data.email ||
          data.url ||
          'unknown') as string | string[],
        title: (data.subject || data.title) as string | undefined,
        message: this.config.captureMessage
          ? ((data.body || data.message || data.text || data.content) as string | undefined)
          : undefined,
        metadata: (data.metadata || data.meta) as Record<string, unknown> | undefined,
      };
    }

    // Handle positional API: sendEmail(recipient, subject, body)
    return {
      recipient: String(args[0]),
      title: args[1] ? String(args[1]) : undefined,
      message: this.config.captureMessage && args[2] ? String(args[2]) : undefined,
      metadata: args[3] as Record<string, unknown> | undefined,
    };
  }

  private collectEntry(
    type: 'email' | 'sms' | 'push' | 'socket' | 'webhook',
    recipient: string | string[],
    title?: string,
    message?: string,
    metadata?: Record<string, unknown>,
    status: 'sent' | 'failed' = 'sent',
    duration: number = 0,
    error?: string,
  ): void {
    const payload: NotificationEntry['payload'] = {
      type,
      recipient: this.maskRecipient(recipient),
      title,
      message: this.captureMessage(message),
      metadata: this.captureMetadata(metadata),
      status,
      duration,
      error,
      ...notCaptured({
        field: 'message',
        option: 'watchers.notification.captureMessage',
        on: this.config.captureMessage === true,
      }),
    };

    this.collector.collect('notification', payload);
  }

  /**
   * Mask recipient information for privacy.
   * Examples:
   * - Email: john@example.com -> j***@example.com
   * - Phone: +1234567890 -> +123***7890
   */
  private maskRecipient(recipient: string | string[]): string | string[] {
    if (Array.isArray(recipient)) {
      return recipient.map((r) => this.maskSingleRecipient(r));
    }
    return this.maskSingleRecipient(recipient);
  }

  private maskSingleRecipient(recipient: string): string {
    // A URL keeps only its origin: a webhook URL often carries its secret in
    // the path or the query.
    if (/^https?:\/\//i.test(recipient)) {
      try {
        return `${new URL(recipient).origin}/***`;
      } catch {
        // Not a URL after all; masked like anything else below.
      }
    }

    // Email masking
    if (recipient.includes('@')) {
      const [localPart, domain] = recipient.split('@');
      if (localPart.length <= 1) {
        return `${localPart}***@${domain}`;
      }
      return `${localPart[0]}***@${domain}`;
    }

    // Phone number masking (assumes format like +1234567890)
    if (recipient.startsWith('+') && recipient.length > 6) {
      const firstPart = recipient.substring(0, 4);
      const lastPart = recipient.substring(recipient.length - 4);
      return `${firstPart}***${lastPart}`;
    }

    // Generic masking - show first character only
    if (recipient.length <= 1) {
      return '***';
    }
    return `${recipient[0]}***`;
  }

  /**
   * Capture message content with size limits
   */
  private captureMessage(message?: string): string | undefined {
    if (!message || !this.config.captureMessage) {
      return undefined;
    }

    // Limit message size to prevent bloating storage
    const maxSize = 1024; // 1KB
    if (message.length > maxSize) {
      return message.substring(0, maxSize) + '... (truncated)';
    }

    return message;
  }

  /**
   * Capture metadata with size limits
   */
  private captureMetadata(metadata?: Record<string, unknown>): Record<string, unknown> | undefined {
    if (!metadata) return undefined;

    return capturePayload(metadata, 2048) as Record<string, unknown>;
  }
}
