import { Global, Module } from '@nestjs/common';
import { NESTLENS_NOTIFICATION_SERVICE } from 'nestlens';
import { NotificationService } from './notification.service';

@Global()
@Module({
  providers: [
    NotificationService,
    {
      provide: NESTLENS_NOTIFICATION_SERVICE,
      useExisting: NotificationService,
    },
  ],
  exports: [NotificationService],
})
export class NotificationsModule {}
