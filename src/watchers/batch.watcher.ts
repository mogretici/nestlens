import { Inject, Injectable, OnModuleDestroy, OnModuleInit, Optional } from '@nestjs/common';
import { ModuleRef } from '@nestjs/core';
import { CollectorService } from '../core/collector.service';
import { attachHosts } from './host-token';
import { BatchWatcherConfig, NestLensConfig, NESTLENS_CONFIG } from '../nestlens.config';
import { BatchEntry } from '../types';
import { resolveWatcherConfig } from './watcher-config';
import { ReportsWatcherStatus, WatcherStatus, hostWatcherStatus } from './watcher-status';
import { WrappedMethods, wrapMethodPreservingShape } from './wrap-method';
import { InternalLogger } from '../core/internal-logger';

/**
 * Token for injecting batch processor service
 */
export const NESTLENS_BATCH_PROCESSOR = Symbol('NESTLENS_BATCH_PROCESSOR');

/**
 * BatchWatcher tracks batch/bulk operations in NestJS applications.
 * Monitors batch processing operations, capturing total/processed/failed items,
 * duration, memory usage, and status.
 */
@Injectable()
export class BatchWatcher implements OnModuleInit, OnModuleDestroy, ReportsWatcherStatus {
  private readonly logger = new InternalLogger(BatchWatcher.name);
  private readonly config: BatchWatcherConfig;
  /** A watcher for each further host provided under the same token. */
  private siblings: BatchWatcher[] = [];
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
    @Inject(NESTLENS_BATCH_PROCESSOR)
    private batchProcessor?: unknown,
    @Optional()
    private readonly moduleRef?: ModuleRef,
  ) {
    const watcherConfig = nestlensConfig.watchers?.batch;
    this.config = resolveWatcherConfig(watcherConfig);
  }

  onModuleInit() {
    if (!this.config.enabled) {
      return;
    }

    const attached = attachHosts({
      injected: this.batchProcessor,
      moduleRef: this.moduleRef,
      token: NESTLENS_BATCH_PROCESSOR,
      logger: this.logger,
      watcher: 'BatchWatcher',
      sibling: (host) => new BatchWatcher(this.collector, this.nestlensConfig, host as never),
    });
    this.batchProcessor = attached.host as typeof this.batchProcessor;
    this.siblings = attached.siblings;
    this.releaseHosts = attached.release;

    // Check if batch processor was provided
    if (!this.batchProcessor) {
      this.logger.debug(
        'BatchWatcher: No batch processor found. ' +
          'To enable batch tracking, provide a batch processor service or call trackBatch() manually.',
      );
      return;
    }

    this.setupInterceptors();
  }

  watcherStatus(): WatcherStatus {
    return hostWatcherStatus({
      enabled: this.config.enabled === true,
      page: 'watchers/batch',
      section: 'provide-batch-processor',
      recording: this.isRecording()
        ? 'Recording the object provided under NESTLENS_BATCH_PROCESSOR.'
        : this.manuallyTracked
          ? 'Recording what trackBatch() is called with.'
          : undefined,
      unusable: this.batchProcessor
        ? 'The object provided under NESTLENS_BATCH_PROCESSOR has none of process, processBatch, bulk or bulkProcess, so it records only what trackBatch() is called with.'
        : undefined,
      missing:
        'Nothing is provided under NESTLENS_BATCH_PROCESSOR, so it records only what trackBatch() is called with, and nothing has been yet.',
      whenMissing: 'manual',
    });
  }

  private isRecording(): boolean {
    return (this.wrapped?.size ?? 0) > 0 || this.siblings.some((sibling) => sibling.isRecording());
  }

  private setupInterceptors(): void {
    if (!this.batchProcessor) return;

    this.wrapped = new WrappedMethods(this.batchProcessor as Record<string, unknown>);

    // Try to wrap common batch processing methods
    for (const method of ['process', 'processBatch', 'bulk', 'bulkProcess']) {
      this.wrapped.replace(method, (original) =>
        wrapMethodPreservingShape(
          original,
          ({ args, result, error, durationMs, context }) => {
            const [name, items, options] = args as [string, unknown[], unknown?];
            const total = Array.isArray(items) ? items.length : 0;
            const memoryDelta =
              context === undefined ? undefined : process.memoryUsage().heapUsed - context;

            if (error) {
              this.collectEntry(
                name,
                method,
                total,
                0,
                total,
                durationMs,
                this.getBatchSize(options),
                'failed',
                [error instanceof Error ? error.message : String(error)],
                memoryDelta,
              );
              return;
            }

            const { processed, failed, errors } = this.parseResult(result, total);

            this.collectEntry(
              name,
              method,
              total,
              processed,
              failed,
              durationMs,
              this.getBatchSize(options),
              statusOf(processed, failed),
              errors,
              memoryDelta,
            );
          },
          this.config.trackMemory === false ? undefined : () => process.memoryUsage().heapUsed,
        ),
      );
    }

    this.logger.log('Batch interceptors installed');
  }

  onModuleDestroy(): void {
    for (const sibling of this.siblings) sibling.onModuleDestroy();
    this.siblings = [];
    this.releaseHosts();
    this.releaseHosts = () => undefined;

    this.wrapped?.restore();
    this.wrapped = undefined;
  }

  /**
   * Manual tracking method for batch operations.
   * Call this method to track batch operations that aren't automatically intercepted.
   *
   * @param name - Name of the batch operation
   * @param operation - Type of operation (e.g., 'import', 'export', 'transform')
   * @param totalItems - Total number of items to process
   * @param processedItems - Number of items successfully processed
   * @param failedItems - Number of items that failed
   * @param duration - Duration in milliseconds
   * @param options - Additional options (batchSize, errors, memory)
   */
  trackBatch(
    name: string,
    operation: string,
    totalItems: number,
    processedItems: number,
    failedItems: number,
    duration: number,
    options?: {
      batchSize?: number;
      errors?: string[];
      memory?: number;
    },
  ): void {
    // Off means off for the manual API too: it is injectable either way.
    if (!this.config.enabled) return;

    this.manuallyTracked = true;

    this.collectEntry(
      name,
      operation,
      totalItems,
      processedItems,
      failedItems,
      duration,
      options?.batchSize,
      statusOf(processedItems, failedItems),
      options?.errors,
      options?.memory,
    );
  }

  private collectEntry(
    name: string,
    operation: string,
    totalItems: number,
    processedItems: number,
    failedItems: number,
    duration: number,
    batchSize?: number,
    status: 'completed' | 'partial' | 'failed' = 'completed',
    errors?: string[],
    memory?: number,
  ): void {
    const payload: BatchEntry['payload'] = {
      name,
      operation,
      totalItems,
      processedItems,
      failedItems,
      duration,
      batchSize,
      status,
      errors,
      memory,
    };

    this.collector.collect('batch', payload);
  }

  /**
   * The counts a batch method returned, read as the documentation describes.
   *
   * Each count is taken only when it is a number: `processed: 0` is an answer,
   * and reading it with `||` turned an import that rejected every row into one
   * that processed all of them. A count left out is what the other one leaves
   * of the total; with neither, every item is taken as processed.
   */
  private parseResult(
    result: unknown,
    totalItems: number,
  ): {
    processed: number;
    failed: number;
    errors: string[];
  } {
    if (typeof result !== 'object' || result === null) {
      return { processed: totalItems, failed: 0, errors: [] };
    }

    const r = result as Record<string, unknown>;
    const listed = Array.isArray(r.errors) ? r.errors : Array.isArray(r.failures) ? r.failures : [];
    const errors = listed.map(String);

    const reportedProcessed = firstCount(r, ['processed', 'successful', 'success']);
    const reportedFailed =
      firstCount(r, ['failed']) ?? (errors.length > 0 ? errors.length : undefined);

    const processed = reportedProcessed ?? Math.max(totalItems - (reportedFailed ?? 0), 0);
    const failed = reportedFailed ?? 0;

    return { processed, failed, errors };
  }

  private getBatchSize(options: unknown): number | undefined {
    try {
      if (typeof options === 'object' && options !== null) {
        const o = options as Record<string, unknown>;
        return (o.batchSize || o.chunkSize || o.size) as number | undefined;
      }
      return undefined;
    } catch {
      return undefined;
    }
  }
}

/** `completed` when nothing failed, `partial` when some did, `failed` when all did. */
const statusOf = (processed: number, failed: number): 'completed' | 'partial' | 'failed' =>
  failed === 0 ? 'completed' : processed > 0 ? 'partial' : 'failed';

/** The first of `keys` that holds a finite, non-negative number. */
const firstCount = (record: Record<string, unknown>, keys: string[]): number | undefined => {
  for (const key of keys) {
    const value = record[key];
    if (typeof value === 'number' && Number.isFinite(value) && value >= 0) return value;
  }
  return undefined;
};
