import { CACHE_MANAGER } from '@nestjs/cache-manager';
import { Inject, Injectable, NotFoundException } from '@nestjs/common';
import { EventEmitter2 } from '@nestjs/event-emitter';
import { InjectRepository } from '@nestjs/typeorm';
import type { Cache } from 'cache-manager';
import { Repository } from 'typeorm';
import { ProductViewedEvent } from './product-viewed.event';
import { Product } from './product.entity';

const PRODUCT_TTL_MS = 60_000;

export const productCacheKey = (id: number): string => `product:${id}`;

@Injectable()
export class ProductsService {
  constructor(
    @InjectRepository(Product) private readonly products: Repository<Product>,
    @Inject(CACHE_MANAGER) private readonly cache: Cache,
    private readonly events: EventEmitter2,
  ) {}

  findAll(category?: string, limit?: number): Promise<Product[]> {
    return this.products.find({
      where: category ? { category } : {},
      order: { id: 'ASC' },
      take: limit,
    });
  }

  /** A product through the cache, which the `warm-product-cache` task fills at startup. */
  async findOne(id: number): Promise<Product> {
    const key = productCacheKey(id);
    const cached = await this.cache.get<Product>(key);
    if (cached) return cached;

    const product = await this.products.findOneBy({ id });
    if (!product) throw new NotFoundException(`There is no product ${id}`);

    await this.cache.set(key, product, PRODUCT_TTL_MS);
    return product;
  }

  async view(id: number): Promise<Product> {
    const product = await this.findOne(id);
    this.events.emit('product.viewed', new ProductViewedEvent(product.id));
    return product;
  }

  async update(
    id: number,
    changes: { name?: string; price?: number },
  ): Promise<Product> {
    const product = await this.products.findOneBy({ id });
    if (!product) throw new NotFoundException(`There is no product ${id}`);

    const saved = await this.products.save(
      this.products.merge(product, changes),
    );
    await this.cache.del(productCacheKey(id));
    return saved;
  }

  async warmCache(): Promise<number> {
    const products = await this.products.find();
    await Promise.all(
      products.map((product) =>
        this.cache.set(productCacheKey(product.id), product, PRODUCT_TTL_MS),
      ),
    );
    return products.length;
  }
}
