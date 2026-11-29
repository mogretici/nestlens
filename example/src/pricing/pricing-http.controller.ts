import {
  Controller,
  Get,
  Inject,
  NotFoundException,
  Param,
  ParseIntPipe,
  Query,
} from '@nestjs/common';
import { ClientProxy } from '@nestjs/microservices';
import { ApiOperation, ApiTags } from '@nestjs/swagger';
import { firstValueFrom } from 'rxjs';
import { isPricingError, PRICING_CLIENT } from './pricing.constants';
import type { Quote, QuoteRequest } from './pricing.constants';

/** The HTTP way in to the pricing microservice, through a TCP `ClientProxy`. */
@ApiTags('pricing')
@Controller('pricing')
export class PricingHttpController {
  constructor(@Inject(PRICING_CLIENT) private readonly pricing: ClientProxy) {}

  @Get(':productId')
  @ApiOperation({ summary: 'A quote, asked of the pricing microservice' })
  async quote(
    @Param('productId', ParseIntPipe) productId: number,
    @Query('quantity') quantity?: string,
  ): Promise<Quote> {
    const request: QuoteRequest = {
      productId,
      quantity: Math.max(1, Number(quantity) || 1),
    };

    try {
      const quote = await firstValueFrom(
        this.pricing.send<Quote, QuoteRequest>('pricing.quote', request),
      );
      // An event: sent, and answered by nobody.
      this.pricing.emit('pricing.viewed', { productId });
      return quote;
    } catch (error) {
      if (isPricingError(error)) throw new NotFoundException(error.message);
      throw error;
    }
  }
}
