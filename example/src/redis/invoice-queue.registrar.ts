import { InjectQueue } from '@nestjs/bullmq';
import { Injectable, Logger, OnModuleInit } from '@nestjs/common';
import type { Queue } from 'bullmq';
import { JobWatcher } from 'nestlens';
import { INVOICE_QUEUE } from './invoice.processor';
import { errorCode, logEachNewCode } from './redis-errors';

/** Hands the queue to the job watcher, as its documentation shows. */
@Injectable()
export class InvoiceQueueRegistrar implements OnModuleInit {
  private readonly logger = new Logger(InvoiceQueueRegistrar.name);

  constructor(
    @InjectQueue(INVOICE_QUEUE) private readonly queue: Queue,
    private readonly jobWatcher: JobWatcher,
  ) {}

  /**
   * Nothing here waits on Redis. ioredis retries a server it cannot reach for
   * ever, so an awaited drain held the whole bootstrap for good when Redis was
   * down; `setupBullMQQueue()` returns without waiting for it either.
   */
  async onModuleInit(): Promise<void> {
    this.queue.on(
      'error',
      logEachNewCode(
        (message) => this.logger.warn(message),
        `The ${INVOICE_QUEUE} queue`,
      ),
    );
    await this.jobWatcher.setupBullMQQueue(this.queue, INVOICE_QUEUE);

    // The database is in memory and starts again with every process, so a job
    // a previous process left waiting or delayed names an order this one does
    // not have. Redis outlives the process; its queue is emptied to match,
    // once it can be reached.
    this.queue.drain(true).catch((error: unknown) => {
      this.logger.warn(
        `Could not empty the ${INVOICE_QUEUE} queue (${errorCode(error)})`,
      );
    });
  }
}
