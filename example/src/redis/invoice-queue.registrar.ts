import { InjectQueue } from '@nestjs/bullmq';
import { Injectable, OnModuleInit } from '@nestjs/common';
import type { Queue } from 'bullmq';
import { JobWatcher } from 'nestlens';
import { INVOICE_QUEUE } from './invoice.processor';

/** Hands the queue to the job watcher, as its documentation shows. */
@Injectable()
export class InvoiceQueueRegistrar implements OnModuleInit {
  constructor(
    @InjectQueue(INVOICE_QUEUE) private readonly queue: Queue,
    private readonly jobWatcher: JobWatcher,
  ) {}

  async onModuleInit(): Promise<void> {
    // The database is in memory and starts again with every process, so a job
    // a previous process left waiting or delayed names an order this one does
    // not have. Redis outlives the process; its queue is emptied to match.
    await this.queue.drain(true);
    await this.jobWatcher.setupBullMQQueue(this.queue, INVOICE_QUEUE);
  }
}
