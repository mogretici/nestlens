import { Inject, Injectable } from '@nestjs/common';
import { OnEvent } from '@nestjs/event-emitter';
import type Redis from 'ioredis';
import { ProductViewedEvent } from '../products/product-viewed.event';
import { REDIS_CLIENT } from './redis-client';

export const RECENTLY_VIEWED = 'products:recently-viewed';
export const viewsKey = (productId: number): string =>
  `products:${productId}:views`;
const VIEWS_TTL_S = 24 * 60 * 60;

/** Counts product views in Redis, a day at a time. */
@Injectable()
export class ProductViewsListener {
  constructor(@Inject(REDIS_CLIENT) private readonly redis: Redis) {}

  @OnEvent('product.viewed')
  async record({ productId }: ProductViewedEvent): Promise<void> {
    const key = viewsKey(productId);
    const views = await this.redis.incr(key);
    if (views === 1) await this.redis.expire(key, VIEWS_TTL_S);
    await this.redis.lpush(RECENTLY_VIEWED, String(productId));
    await this.redis.hset(`products:${productId}:last-view`, {
      at: new Date().toISOString(),
      views: String(views),
    });
  }
}
