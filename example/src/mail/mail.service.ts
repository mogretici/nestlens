import { Inject, Injectable, Logger } from '@nestjs/common';
import type { Transporter } from 'nodemailer';
import type { Order } from '../orders/order.entity';
import type { User } from '../users/user.entity';

export const MAILER = Symbol('MAILER');

@Injectable()
export class MailService {
  private readonly logger = new Logger(MailService.name);

  constructor(@Inject(MAILER) private readonly mailer: Transporter) {}

  async sendWelcome(user: User): Promise<void> {
    await this.mailer.sendMail({
      to: user.email,
      subject: `Welcome, ${user.name}!`,
      text: `Hi ${user.name}, your account is ready.`,
      html: `<h1>Welcome, ${escapeHtml(user.name)}!</h1><p>Your account is ready.</p>`,
    });
    this.logger.log(`Welcome mail sent to user ${user.id}`);
  }

  async sendOrderConfirmation(order: Order, user: User): Promise<void> {
    await this.mailer.sendMail({
      to: user.email,
      bcc: 'orders@example.com',
      subject: `Order #${order.id} confirmed`,
      text: `We received your order #${order.id} for $${order.total.toFixed(2)}.`,
    });
  }

  async sendInvoice(order: Order, to: string, html: string): Promise<void> {
    await this.mailer.sendMail({
      to,
      subject: `Invoice for order #${order.id}`,
      html,
    });
  }
}

const escapeHtml = (value: string): string =>
  value.replace(/[&<>"']/g, (character) => `&#${character.charCodeAt(0)};`);
