import { Controller, Logger } from '@nestjs/common';
import {
  EventPattern,
  MessagePattern,
  Payload,
  RpcException,
} from '@nestjs/microservices';
import { InjectRepository } from '@nestjs/typeorm';
import { Repository } from 'typeorm';
import { Product } from '../products/product.entity';
import type { PricingError, Quote, QuoteRequest } from './pricing.constants';

/**
 * The pricing microservice: TCP handlers on the same process, connected with
 * `app.connectMicroservice()` in `main.ts`. NestLens records each message,
 * what it answered, and the query it ran while answering.
 */
@Controller()
export class PricingController {
  private readonly logger = new Logger(PricingController.name);

  constructor(
    @InjectRepository(Product) private readonly products: Repository<Product>,
  ) {}

  @MessagePattern('pricing.quote')
  async quote(@Payload() request: QuoteRequest): Promise<Quote> {
    const product = await this.products.findOneBy({ id: request.productId });
    if (!product) {
      const error: PricingError = {
        code: 'PRODUCT_NOT_FOUND',
        message: `No product ${request.productId} to price`,
      };
      throw new RpcException(error);
    }

    return {
      productId: product.id,
      unitPrice: product.price,
      quantity: request.quantity,
      total: product.price * request.quantity,
    };
  }

  @EventPattern('pricing.viewed')
  viewed(@Payload() event: { productId: number }): void {
    this.logger.log(`A quote for product ${event.productId} was viewed`);
  }
}
