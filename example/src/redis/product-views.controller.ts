import { Controller, Get, Inject } from '@nestjs/common';
import { ApiOperation, ApiTags } from '@nestjs/swagger';
import type Redis from 'ioredis';
import { RECENTLY_VIEWED, viewsKey } from './product-views.listener';
import { REDIS_CLIENT } from './redis-client';

/** Served only when `REDIS_URL` is set. */
@ApiTags('products')
@Controller('products/views')
export class ProductViewsController {
  constructor(@Inject(REDIS_CLIENT) private readonly redis: Redis) {}

  @Get('recent')
  @ApiOperation({ summary: 'Recently viewed product ids, from Redis' })
  async recent(): Promise<number[]> {
    const ids = await this.redis.lrange(RECENTLY_VIEWED, 0, 9);
    return ids.map(Number);
  }

  @Get('counts')
  @ApiOperation({ summary: "Today's view count per recently viewed product" })
  async counts(): Promise<Record<string, number>> {
    const ids = [...new Set(await this.redis.lrange(RECENTLY_VIEWED, 0, 49))];
    if (ids.length === 0) return {};
    const counts = await this.redis.mget(ids.map((id) => viewsKey(Number(id))));
    return Object.fromEntries(ids.map((id, i) => [id, Number(counts[i] ?? 0)]));
  }
}
