import { Injectable, Logger } from '@nestjs/common';
import { OnEvent } from '@nestjs/event-emitter';
import { InjectRepository } from '@nestjs/typeorm';
import { Repository } from 'typeorm';
import { MailService } from '../mail/mail.service';
import { NotificationService } from '../notifications/notification.service';
import { User } from '../users/user.entity';
import { SelfUrl } from '../warehouse/self-url';
import { OrderCreatedEvent, OrderStatusChangedEvent } from './order-events';

@Injectable()
export class OrderEventsListener {
  private readonly logger = new Logger(OrderEventsListener.name);

  constructor(
    private readonly mail: MailService,
    private readonly notifications: NotificationService,
    @InjectRepository(User) private readonly users: Repository<User>,
    private readonly self: SelfUrl,
  ) {}

  @OnEvent('order.created')
  async confirm({ order }: OrderCreatedEvent): Promise<void> {
    if (order.userId === null) return;
    const user = await this.users.findOneBy({ id: order.userId });
    if (user) await this.mail.sendOrderConfirmation(order, user);
  }

  /**
   * Every channel is tried, and one failing does not undo the status change
   * or stop the others — the way a notification fan-out has to behave.
   */
  @OnEvent('order.shipped')
  @OnEvent('order.cancelled')
  async notify({ order }: OrderStatusChangedEvent): Promise<void> {
    const user = order.user;
    const what = `Order #${order.id} is ${order.status}`;

    const outcomes = await Promise.allSettled([
      this.notifications.sendSocket({
        to: `order:${order.id}`,
        event: 'orderStatusChanged',
        data: order,
      }),
      this.notifications.sendWebhook({
        url: this.self.to('/webhooks/order-events'),
        data: { event: `order.${order.status}`, orderId: order.id },
      }),
      ...(user
        ? [
            this.notifications.sendEmail({
              to: user.email,
              subject: what,
              body: `${what}. Thank you for shopping with us.`,
            }),
            Promise.resolve().then(() =>
              this.notifications.sendSms({ to: user.phone, message: what }),
            ),
          ]
        : []),
    ]);

    for (const outcome of outcomes) {
      if (outcome.status === 'rejected') {
        this.logger.warn(
          `A notification for order ${order.id} failed: ${String(outcome.reason)}`,
        );
      }
    }
  }
}
