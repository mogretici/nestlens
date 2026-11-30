---
sidebar_position: 14
---

# Notification Watcher

The Notification Watcher tracks multi-channel notification delivery (email, SMS, push, socket, webhook), monitoring delivery status, recipients, and performance.

## What Gets Captured

- Notification type (email, sms, push, socket, webhook)
- Recipient (masked for privacy)
- Message title/subject
- Message content (if enabled)
- Metadata
- Delivery status (sent, failed)
- Sending duration
- Error messages

## Configuration

```typescript
NestLensModule.forRoot({
  watchers: {
    notification: {
      enabled: true,
      captureMessage: false, // Set to true to capture message content
    },
  },
})
```

## Configuration Options

| Option | Type | Default | Description |
|--------|------|---------|-------------|
| `enabled` | boolean | `false` | Enable/disable notification tracking |
| `captureMessage` | boolean | `false` | Capture message content |

### When an option is off

`captureMessage` is off by default, and every entry then lists the message it
left out under `payload.notCaptured`:
`{ field: 'message', option: 'watchers.notification.captureMessage' }`. The
dashboard's *Message* row says *Not captured — captureMessage is off for the
Notification watcher*.

## Payload Structure

```typescript
interface NotificationEntry {
  type: 'notification';
  payload: {
    type: 'email' | 'sms' | 'push' | 'socket' | 'webhook';
    recipient: string | string[];  // Masked (e.g., "j***@example.com")
    title?: string;                // Subject/title
    message?: string;              // Content (if captureMessage: true)
    metadata?: Record<string, unknown>;
    status: 'sent' | 'failed';
    duration: number;              // Send time (ms)
    error?: string;                // Error message
    notCaptured?: { field: string; option: string }[]; // What a capture option kept out
  };
}
```

## Usage Example

### Provide Notification Service

```typescript
import { Module } from '@nestjs/common';
import { NESTLENS_NOTIFICATION_SERVICE } from 'nestlens';

@Module({
  providers: [
    NotificationService,
    {
      provide: NESTLENS_NOTIFICATION_SERVICE,
      useExisting: NotificationService,
    },
  ],
})
export class AppModule {}
```

### Notification Service

```typescript
@Injectable()
export class NotificationService {
  async sendEmail(options: {
    to: string;
    subject: string;
    body: string;
  }) {
    // Automatically tracked
    await this.emailProvider.send(options);
  }

  async sendSms(options: {
    to: string;
    message: string;
  }) {
    await this.smsProvider.send(options);
  }

  async sendPush(options: {
    to: string;
    title: string;
    message: string;
  }) {
    await this.pushProvider.send(options);
  }

  async sendSocket(options: {
    to: string;
    event: string;
    data: any;
  }) {
    await this.socketProvider.emit(options);
  }

  async sendWebhook(options: {
    url: string;
    data: any;
  }) {
    await this.httpClient.post(options.url, options.data);
  }
}
```

### Multi-Channel Notifications

```typescript
@Injectable()
export class UserNotificationService {
  constructor(private notifications: NotificationService) {}

  async notifyUserOrderShipped(userId: string, orderId: string) {
    const user = await this.userService.findOne(userId);

    // Send email notification
    await this.notifications.sendEmail({
      to: user.email,
      subject: 'Your order has shipped!',
      body: `Order #${orderId} is on its way.`,
    });

    // Send push notification
    await this.notifications.sendPush({
      to: user.deviceToken,
      title: 'Order Shipped',
      message: `Order #${orderId} is on its way!`,
    });

    // Send WebSocket notification
    await this.notifications.sendSocket({
      to: userId,
      event: 'order.shipped',
      data: { orderId },
    });
  }
}
```

## Dashboard View

In the NestLens dashboard, notification entries show:

- Timeline of notifications
- Delivery success/failure rates by channel
- Most common notification types
- Recipient patterns (masked)
- Performance by channel
- Error analysis

## Recipient Masking

Recipients are automatically masked for privacy:

### Email Masking
```
john@example.com → j***@example.com
admin@company.com → a***@company.com
```

### Phone Masking
```
+1234567890 → +123***7890
```

### URL Masking
A webhook's recipient is its `url`, kept to its origin — a webhook URL often
carries its secret in the path or the query:
```
https://hooks.slack.com/services/T000/B000/XXXX → https://hooks.slack.com/***
```

### Generic Masking
```
user123 → u***
```

## Message Capture

By default, message content is NOT captured. Enable with caution:

```typescript
NestLensModule.forRoot({
  watchers: {
    notification: {
      captureMessage: true, // Be careful with sensitive data!
    },
  },
})
```

Messages are limited to 1KB to prevent storage bloat.

## Related Watchers

- [Mail Watcher](./mail) - Dedicated email tracking
- [Request Watcher](./request) - See which requests triggered notifications
- [Event Watcher](./event) - Track events that trigger notifications
