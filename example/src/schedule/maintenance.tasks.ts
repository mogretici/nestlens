import { Injectable, Logger } from '@nestjs/common';
import { Cron, CronExpression, Interval, Timeout } from '@nestjs/schedule';
import { InjectRepository } from '@nestjs/typeorm';
import { LessThan, Repository } from 'typeorm';
import { Order } from '../orders/order.entity';
import { Product } from '../products/product.entity';
import { ProductsService } from '../products/products.service';

const LOW_STOCK = 5;
const PENDING_FOR_MS = 24 * 60 * 60 * 1000;

/**
 * The application's housekeeping, on `@nestjs/schedule`'s decorators.
 *
 * The schedule watcher finds these by itself. Slow on purpose — a minute, half
 * a minute, once at startup — so the Schedule tab fills without drowning the
 * others.
 */
@Injectable()
export class MaintenanceTasks {
  private readonly logger = new Logger(MaintenanceTasks.name);

  constructor(
    private readonly products: ProductsService,
    @InjectRepository(Product)
    private readonly productRows: Repository<Product>,
    @InjectRepository(Order) private readonly orders: Repository<Order>,
  ) {}

  @Timeout('warm-product-cache', 1_000)
  async warmProductCache(): Promise<void> {
    const count = await this.products.warmCache();
    this.logger.log(`Product cache warmed with ${count} products`);
  }

  @Interval('low-stock-check', 30_000)
  async checkLowStock(): Promise<void> {
    const low = await this.productRows.findBy({ stock: LessThan(LOW_STOCK) });
    for (const product of low) {
      this.logger.warn(`Low stock: ${product.name} has ${product.stock} left`);
    }
  }

  @Cron(CronExpression.EVERY_MINUTE, { name: 'expire-stale-orders' })
  async expireStaleOrders(): Promise<void> {
    const { affected } = await this.orders.update(
      {
        status: 'pending',
        createdAt: LessThan(new Date(Date.now() - PENDING_FOR_MS)),
      },
      { status: 'cancelled' },
    );
    if (affected) this.logger.log(`Cancelled ${affected} stale order(s)`);
  }
}
