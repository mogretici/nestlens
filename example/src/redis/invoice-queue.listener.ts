import { InjectQueue } from '@nestjs/bullmq';
import { Injectable } from '@nestjs/common';
import { OnEvent } from '@nestjs/event-emitter';
import type { Queue } from 'bullmq';
import { OrderCreatedEvent } from '../orders/order-events';
import { INVOICE_QUEUE } from './invoice.processor';

const REMINDER_DELAY_MS = 60_000;

/** Queues an order's follow-up work once it is placed. */
@Injectable()
export class InvoiceQueueListener {
  constructor(@InjectQueue(INVOICE_QUEUE) private readonly queue: Queue) {}

  @OnEvent('order.created')
  async enqueue({ order }: OrderCreatedEvent): Promise<void> {
    const data = { orderId: order.id };
    await this.queue.addBulk([
      { name: 'send-invoice', data },
      {
        name: 'sync-to-erp',
        data,
        opts: { attempts: 2, backoff: { type: 'fixed', delay: 500 } },
      },
      { name: 'payment-reminder', data, opts: { delay: REMINDER_DELAY_MS } },
    ]);
  }
}
