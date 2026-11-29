import { HttpService } from '@nestjs/axios';
import { Inject, Injectable, Logger } from '@nestjs/common';
import type { Transporter } from 'nodemailer';
import { firstValueFrom } from 'rxjs';
import { MAILER } from '../mail/mail.service';
import type { Order } from '../orders/order.entity';
import { AppPubSub } from '../pub-sub/pub-sub.module';
import { SelfUrl } from '../warehouse/self-url';

export interface EmailNotification {
  to: string;
  subject: string;
  body: string;
}

export interface SmsNotification {
  to: string | null;
  message: string;
}

export interface SocketNotification {
  to: string;
  event: 'orderStatusChanged';
  data: Order;
}

export interface WebhookNotification {
  url: string;
  data: { event: string; orderId: number };
}

/**
 * One method per channel — the names the notification watcher wraps.
 *
 * Email goes through the same nodemailer transporter as the mail module, a
 * socket notification is a GraphQL subscription event, and a webhook is an
 * HTTP POST to this application's own receiver. There is no SMS provider to
 * run locally, so an SMS is written to the log — and one for a user without a
 * phone number fails, as it would at any provider.
 */
@Injectable()
export class NotificationService {
  private readonly logger = new Logger(NotificationService.name);

  constructor(
    @Inject(MAILER) private readonly mailer: Transporter,
    private readonly http: HttpService,
    private readonly pubSub: AppPubSub,
    private readonly self: SelfUrl,
  ) {}

  async sendEmail(notification: EmailNotification): Promise<void> {
    await this.mailer.sendMail({
      to: notification.to,
      subject: notification.subject,
      text: notification.body,
    });
  }

  sendSms(notification: SmsNotification): void {
    if (!notification.to) {
      throw new Error('The recipient has no phone number');
    }
    this.logger.log(`SMS to ${notification.to}: ${notification.message}`);
  }

  async sendSocket(notification: SocketNotification): Promise<void> {
    await this.pubSub.publish(notification.event, {
      orderStatusChanged: notification.data,
    });
  }

  async sendWebhook(notification: WebhookNotification): Promise<void> {
    await firstValueFrom(
      this.http.post(this.self.to(notification.url), notification.data),
    );
  }
}
