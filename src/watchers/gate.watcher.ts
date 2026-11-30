import { Inject, Injectable, OnModuleDestroy, OnModuleInit, Optional } from '@nestjs/common';
import { ModuleRef } from '@nestjs/core';
import { CollectorService } from '../core/collector.service';
import { attachHosts } from './host-token';
import { GateWatcherConfig, NestLensConfig, NESTLENS_CONFIG } from '../nestlens.config';
import { GateEntry } from '../types';
import { resolveWatcherConfig } from './watcher-config';
import { notCaptured } from './not-captured';
import { ReportsWatcherStatus, WatcherStatus, hostWatcherStatus } from './watcher-status';
import { WrappedMethods, wrapMethodPreservingShape } from './wrap-method';
import { markStructure } from '../core/payload-structure';
import { InternalLogger } from '../core/internal-logger';

/**
 * The context a check records. The subject's fields are its data; the user's
 * are the signed-in user's, which `sensitiveUserFields` masks.
 */
const GATE_CONTEXT = {
  subjectId: 'content',
  subjectType: 'content',
  userEmail: 'user',
  userName: 'user',
  userRoles: 'user',
} as const;

/**
 * Token for injecting authorization/gate service
 */
export const NESTLENS_GATE_SERVICE = Symbol('NESTLENS_GATE_SERVICE');

interface GateArguments {
  gate: string;
  action: string;
  subject?: unknown;
  user?: unknown;
}

/**
 * Reads a wrapped call as `(gate, action?, subject?, user?)`.
 *
 * Only a string names the gate or the action. `allows('update-post', post)` —
 * the shape Laravel made common — names no action, and read by position the
 * post became one: an object in a field the entry types as a string, with the
 * subject and the user lost. A second argument that is not a string therefore
 * starts the subject, and whatever is not named falls back to the method.
 */
const readGateArguments = (method: string, args: unknown[]): GateArguments => {
  const [first, second, ...rest] = args;
  const gate = typeof first === 'string' ? first : method;

  if (typeof second === 'string') {
    const [subject, user] = rest;
    return { gate, action: second || method, subject, user };
  }

  const [user] = rest;
  return { gate, action: method, subject: second, user };
};

/**
 * GateWatcher tracks authorization checks in NestJS applications.
 * Monitors gate/policy evaluations to track what resources users can access,
 * capturing gate name, action, subject, allowed/denied status, and user information.
 */
@Injectable()
export class GateWatcher implements OnModuleInit, OnModuleDestroy, ReportsWatcherStatus {
  private readonly logger = new InternalLogger(GateWatcher.name);
  private readonly config: GateWatcherConfig;
  /** A watcher for each further host provided under the same token. */
  private siblings: GateWatcher[] = [];
  /** Gives back the hosts this watcher took; nothing, if it took none. */
  private releaseHosts: () => void = () => undefined;
  private wrapped?: WrappedMethods;
  /** Set by the first call to the manual API, which is then known to be in use. */
  private manuallyTracked = false;

  constructor(
    private readonly collector: CollectorService,
    @Inject(NESTLENS_CONFIG)
    private readonly nestlensConfig: NestLensConfig,
    @Optional()
    @Inject(NESTLENS_GATE_SERVICE)
    private gateService?: unknown,
    @Optional()
    private readonly moduleRef?: ModuleRef,
  ) {
    const watcherConfig = nestlensConfig.watchers?.gate;
    this.config = resolveWatcherConfig(watcherConfig);
  }

  onModuleInit() {
    if (!this.config.enabled) {
      return;
    }

    const attached = attachHosts({
      injected: this.gateService,
      moduleRef: this.moduleRef,
      token: NESTLENS_GATE_SERVICE,
      logger: this.logger,
      watcher: 'GateWatcher',
      sibling: (host) => new GateWatcher(this.collector, this.nestlensConfig, host as never),
    });
    this.gateService = attached.host as typeof this.gateService;
    this.siblings = attached.siblings;
    this.releaseHosts = attached.release;

    // Check if gate service was provided
    if (!this.gateService) {
      this.logger.debug(
        'GateWatcher: No gate service found. ' +
          'To enable gate tracking, provide a gate/authorization service.',
      );
      return;
    }

    this.setupInterceptors();
  }

  watcherStatus(): WatcherStatus {
    return hostWatcherStatus({
      enabled: this.config.enabled === true,
      page: 'watchers/gate',
      section: 'provide-gate-service',
      recording: this.isRecording()
        ? 'Recording the object provided under NESTLENS_GATE_SERVICE.'
        : this.manuallyTracked
          ? 'Recording what trackCheck() is called with.'
          : undefined,
      unusable: this.gateService
        ? 'The object provided under NESTLENS_GATE_SERVICE has none of check, allows, denies, authorize or can, so it records only what trackCheck() is called with.'
        : undefined,
      missing:
        'Nothing is provided under NESTLENS_GATE_SERVICE, so it records only what trackCheck() is called with, and nothing has been yet.',
      whenMissing: 'manual',
    });
  }

  private isRecording(): boolean {
    return (this.wrapped?.size ?? 0) > 0 || this.siblings.some((sibling) => sibling.isRecording());
  }

  private setupInterceptors(): void {
    if (!this.gateService) return;

    this.wrapped = new WrappedMethods(this.gateService as Record<string, unknown>);

    // Try to wrap common authorization methods
    for (const method of ['check', 'allows', 'denies', 'authorize', 'can']) {
      this.wrapped.replace(method, (original) =>
        wrapMethodPreservingShape(original, ({ args, result, error, durationMs }) => {
          const { gate, action, subject, user } = readGateArguments(method, args);

          // `denies` answers the opposite question, so its `true` is a refusal.
          const allowed = error ? false : method === 'denies' ? !result : Boolean(result);

          this.collectEntry(
            gate,
            action,
            subject,
            allowed,
            user,
            error ? (error instanceof Error ? error.message : String(error)) : undefined,
            durationMs,
          );
        }),
      );
    }

    this.logger.log('Gate interceptors installed');
  }

  /**
   * Puts the authorization service back the way it was.
   *
   * Without this the host goes on calling through a watcher whose collector is
   * gone, and a process that builds the module more than once against the same
   * service — as tests and `nest start --hmr` do — wraps each round on top of
   * the last.
   */
  onModuleDestroy(): void {
    for (const sibling of this.siblings) sibling.onModuleDestroy();
    this.siblings = [];
    this.releaseHosts();
    this.releaseHosts = () => undefined;

    this.wrapped?.restore();
    this.wrapped = undefined;
  }

  /**
   * Manual tracking method for authorization checks.
   * Call this manually from your authorization logic if auto-wrapping doesn't work.
   */
  trackCheck(
    gate: string,
    action: string,
    subject: unknown,
    allowed: boolean,
    user?: unknown,
    reason?: string,
  ): void {
    // Off means off for the manual API too: it is injectable either way.
    if (!this.config.enabled) return;

    this.manuallyTracked = true;

    this.collectEntry(gate, action, subject, allowed, user, reason, 0);
  }

  private collectEntry(
    gate: string,
    action: string,
    subject: unknown,
    allowed: boolean,
    user?: unknown,
    reason?: string,
    duration: number = 0,
  ): void {
    // Check if this gate/ability should be ignored
    if (this.shouldIgnore(gate, action)) {
      return;
    }

    const userId = this.extractUserId(user);
    const subjectName = this.extractSubjectName(subject);

    const payload: GateEntry['payload'] = {
      gate,
      action,
      subject: subjectName,
      allowed,
      userId,
      reason,
      duration,
      context:
        this.config.captureContext !== false ? this.captureContext(subject, user) : undefined,
      ...notCaptured({
        field: 'context',
        option: 'watchers.gate.captureContext',
        on: this.config.captureContext !== false,
      }),
    };

    this.collector.collect('gate', payload);
  }

  /**
   * Check if a gate/ability should be ignored based on configuration
   */
  private shouldIgnore(gate: string, action: string): boolean {
    const ignoreList = this.config.ignoreAbilities;
    if (!ignoreList || ignoreList.length === 0) {
      return false;
    }

    // Check both gate name and action against ignore list
    return ignoreList.some(
      (ignored) => ignored === gate || ignored === action || ignored === `${gate}:${action}`,
    );
  }

  private extractUserId(user: unknown): string | number | undefined {
    if (!user) return undefined;

    try {
      if (typeof user === 'object' && user !== null) {
        const u = user as Record<string, unknown>;
        // Try common user ID fields
        return (u.id || u.userId || u.sub || u._id) as string | number | undefined;
      }
      if (typeof user === 'string' || typeof user === 'number') {
        return user;
      }
      return undefined;
    } catch {
      return undefined;
    }
  }

  private extractSubjectName(subject: unknown): string | undefined {
    if (!subject) return undefined;

    try {
      // If subject is a string, use it directly
      if (typeof subject === 'string') {
        return subject;
      }

      // If subject is an object with a name or type field
      if (typeof subject === 'object' && subject !== null) {
        const s = subject as Record<string, unknown> & { constructor?: { name?: string } };
        return (s.name || s.type || s.constructor?.name) as string | undefined;
      }

      return undefined;
    } catch {
      return undefined;
    }
  }

  private captureContext(subject: unknown, user: unknown): Record<string, unknown> | undefined {
    try {
      const context: Record<string, unknown> = {};

      // Capture subject details
      if (typeof subject === 'object' && subject !== null) {
        const s = subject as Record<string, unknown>;
        if (s.id) context.subjectId = s.id;
        if (s.type) context.subjectType = s.type;
      }

      // Capture user details
      if (typeof user === 'object' && user !== null) {
        const u = user as Record<string, unknown>;
        if (u.email) context.userEmail = u.email;
        if (u.name) context.userName = u.name;
        if (u.roles) context.userRoles = u.roles;
      }

      return Object.keys(context).length > 0 ? markStructure(context, GATE_CONTEXT) : undefined;
    } catch {
      return undefined;
    }
  }
}
