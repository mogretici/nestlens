import { Inject, Injectable, OnModuleDestroy, OnModuleInit, Optional } from '@nestjs/common';
import { ModuleRef } from '@nestjs/core';
import { CollectorService } from '../core/collector.service';
import { attachHosts } from './host-token';
import { wrapMethodPreservingShape } from './wrap-method';
import { RedisWatcherConfig, NestLensConfig, NESTLENS_CONFIG } from '../nestlens.config';
import { RedisEntry } from '../types';
import { resolveWatcherConfig } from './watcher-config';
import { capturePayload } from './capture-payload';
import { maskReplacementOf } from '../core/mask-replacement';
import { ReportsWatcherStatus, WatcherStatus, hostWatcherStatus } from './watcher-status';
import { InternalLogger } from '../core/internal-logger';

type RedisCommand = (...args: unknown[]) => unknown;

/**
 * Token for injecting Redis client
 */
export const NESTLENS_REDIS_CLIENT = Symbol('NESTLENS_REDIS_CLIENT');

/**
 * Sensitive key patterns that should be masked in results
 */
const SENSITIVE_KEY_PATTERNS = [
  'password',
  'token',
  'secret',
  'auth',
  'key',
  'credential',
  'session',
];

/**
 * RedisWatcher monitors Redis operations and tracks command execution,
 * performance metrics, and results while masking sensitive data.
 */
@Injectable()
export class RedisWatcher implements OnModuleInit, OnModuleDestroy, ReportsWatcherStatus {
  private readonly logger = new InternalLogger(RedisWatcher.name);
  private readonly config: RedisWatcherConfig;
  /** What a masked argument or result is recorded as, as the collector records one. */
  private readonly maskReplacement: string;
  /** A watcher for each further host provided under the same token. */
  private siblings: RedisWatcher[] = [];
  /** Gives back the hosts this watcher took; nothing, if it took none. */
  private releaseHosts: () => void = () => undefined;
  private originalMethods?: Map<string, RedisCommand>;

  constructor(
    private readonly collector: CollectorService,
    @Inject(NESTLENS_CONFIG)
    private readonly nestlensConfig: NestLensConfig,
    @Optional()
    @Inject(NESTLENS_REDIS_CLIENT)
    private redisClient?: unknown,
    @Optional()
    private readonly moduleRef?: ModuleRef,
  ) {
    const watcherConfig = nestlensConfig.watchers?.redis;
    this.config = resolveWatcherConfig(watcherConfig);
    this.maskReplacement = maskReplacementOf(nestlensConfig.security?.dataMasking?.maskReplacement);
  }

  onModuleInit() {
    if (!this.config.enabled) {
      return;
    }

    const attached = attachHosts({
      injected: this.redisClient,
      moduleRef: this.moduleRef,
      token: NESTLENS_REDIS_CLIENT,
      logger: this.logger,
      watcher: 'RedisWatcher',
      sibling: (host) => new RedisWatcher(this.collector, this.nestlensConfig, host as never),
    });
    this.redisClient = attached.host as typeof this.redisClient;
    this.siblings = attached.siblings;
    this.releaseHosts = attached.release;

    // Check if Redis client was provided
    if (!this.redisClient) {
      this.logger.debug(
        'RedisWatcher: No Redis client found. ' +
          'To enable Redis tracking, inject your Redis client with the NESTLENS_REDIS_CLIENT token.',
      );
      return;
    }

    this.setupInterceptors();
  }

  watcherStatus(): WatcherStatus {
    const status = this.hostStatus();
    if (status.state !== 'recording') return status;

    const connection = connectionOf(this.redisClient, this.lost);
    if (connection.kind === 'down') {
      return {
        ...status,
        state: 'waiting',
        reason:
          `The Redis client provided under NESTLENS_REDIS_CLIENT is not connected (${connection.said}): ` +
          'its commands wait until it connects.',
      };
    }
    if (connection.kind === 'lazy') {
      return {
        ...status,
        reason: `${status.reason} It is not connected yet (${connection.said}); its first command connects it.`,
      };
    }
    return status;
  }

  /** What the client last said of a lost connection, until it says it is ready. */
  private lost?: string;
  /** Whether the client has ever said it is ready. */
  private everReady = false;

  followsConnection(): boolean {
    return this.config.enabled === true && this.redisClient !== undefined;
  }

  connectionState(): 'settling' | 'settled' {
    if (this.hostStatus().state !== 'recording' || this.lost || this.everReady) return 'settled';
    const { status } = (this.redisClient ?? {}) as { status?: unknown };
    if (status === 'ready') this.everReady = true;
    return status === 'connecting' || status === 'connect' ? 'settling' : 'settled';
  }
  /** The connection listeners put on the client, to take off again. */
  private readonly connectionListeners: [string, () => void][] = [];

  /**
   * Follows the client's own connection events. Both ioredis and node-redis
   * emit `reconnecting` when a connection has failed and `ready` when they
   * have one again, and ioredis `close` and `end`. Its `status` alone did not
   * tell: ioredis sits in `connecting` for connectTimeout on every attempt at
   * a host that drops packets, and node-redis keeps `isOpen` true while it
   * retries. No `error` listener is added: on ioredis one would silence the
   * error it prints when the application has none, and on node-redis it
   * would stop an unhandled error from crashing the process as it otherwise
   * does.
   */
  private followConnection(): void {
    const client = this.redisClient as
      { on?: (event: string, listener: () => void) => unknown } | undefined;
    if (typeof client?.on !== 'function') return;

    const follow = (event: string, listener: () => void): void => {
      client.on?.(event, listener);
      this.connectionListeners.push([event, listener]);
    };
    for (const event of ['reconnecting', 'close', 'end']) {
      follow(event, () => {
        this.lost = event;
      });
    }
    follow('ready', () => {
      this.lost = undefined;
      this.everReady = true;
    });
  }

  private hostStatus(): WatcherStatus {
    return hostWatcherStatus({
      enabled: this.config.enabled === true,
      page: 'watchers/redis',
      section: 'provide-redis-client-to-nestlens',
      recording: this.isRecording()
        ? 'Recording the Redis client provided under NESTLENS_REDIS_CLIENT.'
        : undefined,
      unusable: this.redisClient
        ? 'The object provided under NESTLENS_REDIS_CLIENT has none of the commands this watcher records (get, set, del, hget, …).'
        : undefined,
      missing: 'No Redis client is provided under NESTLENS_REDIS_CLIENT.',
    });
  }

  private isRecording(): boolean {
    return (
      (this.originalMethods?.size ?? 0) > 0 ||
      this.siblings.some((sibling) => sibling.isRecording())
    );
  }

  private setupInterceptors(): void {
    if (!this.redisClient) return;

    this.originalMethods = new Map();

    // Common Redis commands to track
    const commandsToTrack = [
      'get',
      'set',
      'del',
      'exists',
      'expire',
      'ttl',
      'incr',
      'decr',
      'lpush',
      'rpush',
      'lpop',
      'rpop',
      'lrange',
      'hget',
      'hset',
      'hdel',
      'hgetall',
      'sadd',
      'srem',
      'smembers',
      'zadd',
      'zrem',
      'zrange',
      'mget',
      'mset',
    ];

    // The client is user-supplied and its commands are looked up by name, so
    // the shape is checked at runtime rather than declared.
    const client = this.redisClient as Record<string, unknown> | undefined;
    if (!client) return;

    for (const command of commandsToTrack) {
      const existing = client[command];

      // Skip if command doesn't exist or should be ignored
      if (typeof existing !== 'function' || this.config.ignoreCommands?.includes(command)) {
        continue;
      }

      // What was there, and a bound copy to call through. Storing the bound
      // one was storing something the application never wrote: `destroy` put
      // that back instead, so three module lifecycles against one client left
      // `[Function bound bound bound get]` where `get` had been. The other
      // watchers that do this keep the two apart; these two did not.
      const original = existing as RedisCommand;
      this.originalMethods.set(command, original);

      // Wrap the command
      client[command] = this.wrapCommand(command, original.bind(client));
    }

    this.followConnection();
    this.logger.log('Redis interceptors installed');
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

    const client = this.redisClient as Record<string, unknown> | undefined;
    const off = (client?.off ?? client?.removeListener) as
      ((event: string, listener: () => void) => unknown) | undefined;
    for (const [event, listener] of this.connectionListeners.splice(0)) {
      off?.call(client, event, listener);
    }
    this.lost = undefined;

    if (!client || !this.originalMethods) {
      return;
    }

    for (const [command, original] of this.originalMethods) {
      client[command] = original;
    }
    this.originalMethods = undefined;
  }

  /**
   * Wrapped without changing what a caller gets back.
   *
   * Written `async`, this turned every command into one that returns a
   * promise. ioredis returns promises anyway; a client that does not — node's
   * older callback API, a wrapper an application wrote itself, a test double —
   * had its return value replaced.
   */
  private wrapCommand(command: string, originalMethod: RedisCommand): RedisCommand {
    return wrapMethodPreservingShape(originalMethod, ({ args, result, error, durationMs }) => {
      this.collectEntry(
        command,
        args,
        durationMs,
        error ? 'error' : 'success',
        result,
        error ? (error instanceof Error ? error.message : String(error)) : undefined,
      );
    });
  }

  private collectEntry(
    command: string,
    args: unknown[],
    duration: number,
    status: 'success' | 'error',
    result?: unknown,
    error?: string,
  ): void {
    const keyPattern = this.extractKeyPattern(command, args);
    const isSensitive = this.isSensitiveKey(keyPattern);

    const payload: RedisEntry['payload'] = {
      command,
      args: this.captureArgs(args, isSensitive),
      duration,
      keyPattern,
      status,
      result: this.captureResult(result, isSensitive),
      error,
    };

    this.collector.collect('redis', payload);
  }

  /**
   * Extract the key pattern from command arguments
   */
  private extractKeyPattern(command: string, args: unknown[]): string | undefined {
    if (args.length === 0) return undefined;

    const key = args[0];
    if (typeof key !== 'string') return undefined;

    // For multi-key commands
    if (['mget', 'mset', 'del'].includes(command)) {
      return `${command}(${args.length} keys)`;
    }

    return key;
  }

  /**
   * Check if a key contains sensitive information
   */
  private isSensitiveKey(keyPattern?: string): boolean {
    if (!keyPattern) return false;

    const lowerKey = keyPattern.toLowerCase();
    return SENSITIVE_KEY_PATTERNS.some((pattern) => lowerKey.includes(pattern));
  }

  /**
   * Capture and potentially mask command arguments
   */
  private captureArgs(args: unknown[], isSensitive: boolean): unknown[] {
    if (isSensitive) {
      return args.map((arg, index) => {
        // Keep the key visible but mask values
        if (index === 0 && typeof arg === 'string') {
          return arg; // Keep key visible
        }
        return this.maskReplacement;
      });
    }

    // 1KB default; 0 captures nothing.
    const captured = capturePayload(args, this.config.maxResultSize ?? 1024);

    // The arguments are a list either way, so a truncated one is a list of one.
    return Array.isArray(captured) ? captured : [captured];
  }

  /**
   * Capture and potentially mask result data
   */
  private captureResult(result: unknown, isSensitive: boolean): unknown {
    if (result === undefined || result === null) return undefined;

    if (isSensitive) {
      return this.maskReplacement;
    }

    // 1KB default; 0 captures nothing.
    return capturePayload(result, this.config.maxResultSize ?? 1024);
  }
}

/**
 * Whether a client is down, from its events and what it says of itself.
 *
 * A `reconnecting`, `close` or `end` event since the last `ready` is a
 * connection that failed or was closed. Without one, ioredis's `status` still
 * says `reconnecting`, `close` or `end` for a client handed over in that
 * state, and node-redis's `isOpen` is false for one that is closed. `wait` is
 * ioredis's `lazyConnect` before its first command, which connects it.
 * `connecting` and `connect` with nothing failed are a first connection still
 * being made — every client starts there — and not a fault.
 */
const connectionOf = (
  client: unknown,
  lost: string | undefined,
): { kind: 'up' } | { kind: 'lazy' | 'down'; said: string } => {
  if (lost) return { kind: 'down', said: lost };

  const { status, isOpen } = (client ?? {}) as { status?: unknown; isOpen?: unknown };
  if (typeof status === 'string') {
    if (status === 'reconnecting' || status === 'close' || status === 'end') {
      return { kind: 'down', said: `status: ${status}` };
    }
    if (status === 'wait') return { kind: 'lazy', said: 'status: wait' };
    return { kind: 'up' };
  }
  if (isOpen === false) return { kind: 'down', said: 'isOpen: false' };
  return { kind: 'up' };
};
