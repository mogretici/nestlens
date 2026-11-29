---
sidebar_position: 8
---

# Job Watcher

The Job Watcher monitors Bull and BullMQ job queue processing, tracking job lifecycle, failures, and performance metrics.

## What Gets Captured

- Job name
- Queue name
- Job status (waiting, active, completed, failed, delayed)
- Job data/payload
- Number of attempts
- Processing duration
- Result or error message

## Configuration

```typescript
NestLensModule.forRoot({
  watchers: {
    job: {
      enabled: true,
    },
  },
})
```

## Configuration Options

| Option | Type | Default | Description |
|--------|------|---------|-------------|
| `enabled` | boolean | `false` | Enable/disable job tracking |

## Payload Structure

```typescript
interface JobEntry {
  type: 'job';
  payload: {
    name: string;               // Job name
    queue: string;              // Queue name
    data: unknown;              // Job data (required, truncated to 64KB)
    status: 'waiting' | 'active' | 'completed' | 'failed' | 'delayed';
    attempts: number;           // Number of attempts
    duration?: number;          // Processing time (ms)
    error?: string;             // Error message if failed
    result?: unknown;           // Job result
  };
}
```

## Usage Example

### Setup Bull Queue

```typescript
// Install: npm install @nestjs/bull bull
import { BullModule } from '@nestjs/bull';

@Module({
  imports: [
    BullModule.forRoot({
      redis: {
        host: 'localhost',
        port: 6379,
      },
    }),
    BullModule.registerQueue({
      name: 'email',
    }),
  ],
})
export class AppModule {}
```

### Register Queue with NestLens

```typescript
import { Injectable, OnModuleInit } from '@nestjs/common';
import { InjectQueue } from '@nestjs/bull';
import { Queue } from 'bull';
import { JobWatcher } from 'nestlens';

@Injectable()
export class EmailModule implements OnModuleInit {
  constructor(
    @InjectQueue('email') private emailQueue: Queue,
    private jobWatcher: JobWatcher,
  ) {}

  onModuleInit() {
    // Setup tracking for this queue
    this.jobWatcher.setupQueue(this.emailQueue, 'email');
  }
}
```

### Register a BullMQ Queue with NestLens

BullMQ emits job lifecycle events through a separate `QueueEvents` instance rather than on the `Queue` itself. The Job Watcher exposes dedicated methods for this.

#### Simplified API: `setupBullMQQueue()`

`setupBullMQQueue(queue, queueName?)` is the easiest option. It opens a `QueueEvents` with what the queue itself was built with — its `connection` and its `prefix` — so a queue in another database, on another host or under a prefix of its own is read where it lives, on BullMQ 3, 4, 5 and 6 alike. It reads on from the newest event already in the queue's stream, so a job added straight after it returns is not missed.

It never waits on Redis for long: it resolves once the `QueueEvents` is opened and listened to — after at most a second spent learning where the stream ends — so awaiting it in `onModuleInit` cannot hold up your application's bootstrap, even when Redis is unreachable and ioredis keeps retrying. Queues on the same Redis share that second: once one queue's Redis has not answered within it, the next queue on that Redis does not wait again until it answers. To set several queues up, start them together:

```typescript
await Promise.all(queues.map((queue) => this.jobWatcher.setupBullMQQueue(queue)));
```

One after another costs the same second with Redis down, and nothing with it up. If Redis has not answered within that second, the `QueueEvents` is opened when it does, from where the stream stood when `setupBullMQQueue()` asked — a job added in between is still recorded. A queue still making its first connection is not a fault; one whose Redis does not answer, or reports an error, is. The watcher reports `recording` while any queue records or is connecting, and `waiting` when every queue handed over is failing; either way, a failing queue is named in the reason with the error's code, and each new error code is logged once. When the connection comes back the queue counts as recorded again. A `closeQueueEvents()` call also stops a `QueueEvents` still waiting for Redis's first answer from being opened. Closing the application closes what it opened, and does not wait on an unreachable Redis to do it either:

```typescript
import { Injectable, OnModuleInit, OnModuleDestroy } from '@nestjs/common';
import { InjectQueue } from '@nestjs/bullmq';
import { Queue } from 'bullmq';
import { JobWatcher } from 'nestlens';

@Injectable()
export class EmailModule implements OnModuleInit, OnModuleDestroy {
  constructor(
    @InjectQueue('email') private emailQueue: Queue,
    private jobWatcher: JobWatcher,
  ) {}

  async onModuleInit() {
    // Automatically creates and manages a QueueEvents instance
    await this.jobWatcher.setupBullMQQueue(this.emailQueue, 'email');
  }

  async onModuleDestroy() {
    // Clean up the QueueEvents instances created by setupBullMQQueue
    await this.jobWatcher.closeQueueEvents();
  }
}
```

`closeQueueEvents()` closes every `QueueEvents` instance that `setupBullMQQueue()` created. Call it in `onModuleDestroy` to release the Redis connections cleanly.

#### Manual API: `setupQueueWithEvents()`

If you already manage your own `QueueEvents` lifecycle, use `setupQueueWithEvents(queue, queueEvents, queueName?)` instead. The watcher will not create or close the `QueueEvents` instance — you remain responsible for it:

```typescript
import { Injectable, OnModuleInit } from '@nestjs/common';
import { InjectQueue } from '@nestjs/bullmq';
import { Queue, QueueEvents } from 'bullmq';
import { JobWatcher } from 'nestlens';

@Injectable()
export class EmailModule implements OnModuleInit {
  private readonly queueEvents = new QueueEvents('email', {
    connection: { host: 'localhost', port: 6379 },
  });

  constructor(
    @InjectQueue('email') private emailQueue: Queue,
    private jobWatcher: JobWatcher,
  ) {}

  onModuleInit() {
    this.jobWatcher.setupQueueWithEvents(this.emailQueue, this.queueEvents, 'email');
  }
}
```

### Adding Jobs

```typescript
@Injectable()
export class UserService {
  constructor(@InjectQueue('email') private emailQueue: Queue) {}

  async register(data: RegisterDto) {
    const user = await this.userRepository.save(data);

    // Add job to queue (automatically tracked)
    await this.emailQueue.add('welcome-email', {
      userId: user.id,
      email: user.email,
    });

    return user;
  }
}
```

### Processing Jobs

```typescript
import { Processor, Process } from '@nestjs/bull';
import { Job } from 'bull';

@Processor('email')
export class EmailProcessor {
  @Process('welcome-email')
  async sendWelcomeEmail(job: Job) {
    // Job processing is tracked automatically
    const { userId, email } = job.data;

    await this.emailService.send({
      to: email,
      subject: 'Welcome!',
      template: 'welcome',
    });

    return { sent: true };
  }

  @Process('password-reset')
  async sendPasswordReset(job: Job) {
    const { userId, token } = job.data;
    await this.emailService.sendPasswordReset(userId, token);
  }
}
```

## Dashboard View

![Job Detail View](/img/screenshots/job_detail.png)

In the NestLens dashboard, job entries show:

- Job queue activity timeline
- Job status distribution
- Failed jobs with error messages
- Retry attempts
- Processing duration per job type
- Queue performance metrics

## Job Retry Handling

```typescript
@Process('payment-processing')
async processPayment(job: Job) {
  try {
    await this.paymentGateway.charge(job.data);
    return { success: true };
  } catch (error) {
    // Job will be marked as failed and tracked
    // Bull will automatically retry based on configuration
    throw error;
  }
}
```

## Related Watchers

- [Event Watcher](./event) - Track events that trigger jobs
- [Request Watcher](./request) - See which requests queued jobs
