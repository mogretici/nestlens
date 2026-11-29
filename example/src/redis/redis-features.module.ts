import { BullModule } from '@nestjs/bullmq';
import {
  DynamicModule,
  Inject,
  Logger,
  Module,
  OnModuleDestroy,
} from '@nestjs/common';
import { TypeOrmModule } from '@nestjs/typeorm';
import Redis from 'ioredis';
import { NESTLENS_REDIS_CLIENT } from 'nestlens';
import { Order } from '../orders/order.entity';
import { User } from '../users/user.entity';
import { INVOICE_QUEUE, InvoiceProcessor } from './invoice.processor';
import { InvoiceQueueListener } from './invoice-queue.listener';
import { InvoiceQueueRegistrar } from './invoice-queue.registrar';
import { ProductViewsController } from './product-views.controller';
import { ProductViewsListener } from './product-views.listener';
import { REDIS_CLIENT } from './redis-client';
import { logEachNewCode } from './redis-errors';

/** Keeps this application's keys apart on a Redis that holds others. */
export const KEY_PREFIX = 'nestlens-example:';
export const QUEUE_PREFIX = 'nestlens-example';

const redisLogger = new Logger('Redis');

class RedisClientCloser implements OnModuleDestroy {
  constructor(@Inject(REDIS_CLIENT) private readonly redis: Redis) {}

  async onModuleDestroy(): Promise<void> {
    await this.redis.quit();
  }
}

/**
 * What needs Redis: a BullMQ queue and worker, and an ioredis client.
 *
 * Imported only when `REDIS_URL` is set. Without it the job and redis watchers
 * have nothing to record and say `waiting`, which is the truth — this module
 * does not pretend otherwise.
 */
@Module({})
export class RedisFeaturesModule {
  static forRoot(url: string): DynamicModule {
    return {
      module: RedisFeaturesModule,
      imports: [
        TypeOrmModule.forFeature([Order, User]),
        // Options rather than a client: BullMQ opens and closes its own
        // connections from them, which it does not do for a client handed in.
        BullModule.forRoot({ connection: { url }, prefix: QUEUE_PREFIX }),
        BullModule.registerQueue({ name: INVOICE_QUEUE }),
      ],
      controllers: [ProductViewsController],
      providers: [
        {
          provide: REDIS_CLIENT,
          useFactory: (): Redis => {
            const client = new Redis(url, { keyPrefix: KEY_PREFIX });
            client.on(
              'error',
              logEachNewCode(
                (message) => redisLogger.warn(message),
                'Redis client',
              ),
            );
            return client;
          },
        },
        { provide: NESTLENS_REDIS_CLIENT, useExisting: REDIS_CLIENT },
        RedisClientCloser,
        InvoiceProcessor,
        InvoiceQueueRegistrar,
        InvoiceQueueListener,
        ProductViewsListener,
      ],
    };
  }
}
