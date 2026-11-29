import { OnWorkerEvent, Processor, WorkerHost } from '@nestjs/bullmq';
import { Logger, OnModuleDestroy } from '@nestjs/common';
import { InjectRepository } from '@nestjs/typeorm';
import { UnrecoverableError, type Job } from 'bullmq';
import { Repository } from 'typeorm';
import { MailService } from '../mail/mail.service';
import { Order } from '../orders/order.entity';
import { User } from '../users/user.entity';
import { ViewService } from '../views/view.service';
import { logEachNewCode } from './redis-errors';

export const INVOICE_QUEUE = 'invoices';

export type InvoiceJob =
  | { name: 'send-invoice'; data: { orderId: number } }
  | { name: 'sync-to-erp'; data: { orderId: number } }
  | { name: 'payment-reminder'; data: { orderId: number } };

/**
 * Works the `invoices` queue.
 *
 * `sync-to-erp` fails its first attempt, the way a flaky downstream does, and
 * succeeds on the retry BullMQ schedules after a backoff; for a guest order,
 * which the ERP cannot take, it fails for good. BullMQ reports a failure only
 * when a job will not be retried, so the Jobs tab shows the retry as `delayed`
 * and the guest order's job as `failed`.
 */
@Processor(INVOICE_QUEUE)
export class InvoiceProcessor extends WorkerHost implements OnModuleDestroy {
  private readonly logger = new Logger(InvoiceProcessor.name);
  /** Whether the worker is connected, as far as its events say. */
  private connected = false;

  constructor(
    @InjectRepository(Order) private readonly orders: Repository<Order>,
    @InjectRepository(User) private readonly users: Repository<User>,
    private readonly views: ViewService,
    private readonly mail: MailService,
  ) {
    super();
  }

  @OnWorkerEvent('ready')
  onReady(): void {
    this.connected = true;
  }

  @OnWorkerEvent('error')
  onError(error: unknown): void {
    this.connected = false;
    this.logError(error);
  }

  private readonly logError = logEachNewCode(
    (message) => this.logger.warn(message),
    `The ${INVOICE_QUEUE} worker`,
  );

  /**
   * A worker that is not connected is closed with `close(true)`.
   *
   * `@nestjs/bullmq` closes every worker with `close()`, which first waits for
   * the jobs in flight — and a worker without a connection waits for the
   * connection to tell it there are none, which with ioredis's default retry
   * strategy is never. Measured on BullMQ 6.7: a worker that never connected,
   * and one that connected and then lost Redis, were both still closing after
   * 5 s, and `close(true)` returned at once. Without a connection no job can
   * be finished anyway; BullMQ's stalled-job check hands one that was running
   * to another worker. With a connection, the graceful close is left to
   * `@nestjs/bullmq`.
   *
   * The worker reports `ready` once and a connection error each time one
   * happens, but nothing when it reconnects, so after an error it is taken as
   * not connected until shutdown: a worker that lost Redis and got it back is
   * force-closed too.
   *
   * This must run before `@nestjs/bullmq`'s own close, because BullMQ keeps
   * the first close it is asked for and returns it to every later call. It
   * does: `@nestjs/bullmq`'s BullExplorer lives in its global core module, and
   * Nest 12.6.3 calls `onModuleDestroy` module by module in reverse of the
   * init order (`callDestroyHook`, nest-application-context.js:292-298),
   * which puts that global module after this one (measured: this hook's close
   * starts first). Moving this processor into a global module would put it
   * alongside BullExplorer, with no order between them.
   */
  async onModuleDestroy(): Promise<void> {
    if (!this.connected) await this.worker.close(true);
  }

  async process(job: Job<{ orderId: number }>): Promise<unknown> {
    const order = await this.orders.findOne({
      where: { id: job.data.orderId },
      relations: { items: { product: true } },
    });
    if (!order) throw new Error(`Order ${job.data.orderId} no longer exists`);

    switch (job.name) {
      case 'send-invoice':
        return this.sendInvoice(order);
      case 'sync-to-erp':
        if (order.userId === null) {
          // Retrying cannot fix this, so BullMQ is told not to.
          throw new UnrecoverableError(
            `The ERP needs a customer account for order ${order.id}`,
          );
        }
        if (job.attemptsMade === 0) {
          throw new Error('The ERP timed out (it succeeds on the retry)');
        }
        this.logger.log(`Order ${order.id} synced to the ERP`);
        return { synced: true };
      case 'payment-reminder':
        this.logger.log(`Payment reminder due for order ${order.id}`);
        return { reminded: order.status === 'pending' };
      default:
        throw new Error(`No handler for job ${job.name}`);
    }
  }

  private async sendInvoice(order: Order): Promise<{ sent: boolean }> {
    const user =
      order.userId === null
        ? null
        : await this.users.findOneBy({ id: order.userId });
    if (!user) return { sent: false };

    const html = await this.views.render('order-receipt.html', {
      order,
      lines: order.items.map((item) => ({
        name: item.product?.name ?? `#${item.productId}`,
        quantity: item.quantity,
        price: (item.product?.price ?? 0).toFixed(2),
      })),
      total: order.total.toFixed(2),
    });
    await this.mail.sendInvoice(order, user.email, html);
    return { sent: true };
  }
}
