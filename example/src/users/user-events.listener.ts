import { Injectable } from '@nestjs/common';
import { OnEvent } from '@nestjs/event-emitter';
import { MailService } from '../mail/mail.service';
import { UserCreatedEvent } from './user-created.event';

@Injectable()
export class UserEventsListener {
  constructor(private readonly mail: MailService) {}

  @OnEvent('user.created')
  async sendWelcomeMail({ user }: UserCreatedEvent): Promise<void> {
    await this.mail.sendWelcome(user);
  }
}
