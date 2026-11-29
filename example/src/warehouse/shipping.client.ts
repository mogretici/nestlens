import { Injectable, NotFoundException } from '@nestjs/common';
import { SelfUrl } from './self-url';
import type { ShippingQuote } from './warehouse.controller';

/**
 * Asks the warehouse for a shipping quote with the global `fetch`.
 *
 * Nothing is handed to NestLens for this: the HTTP client watcher records a
 * `fetch` call through Node's diagnostics channels, the way it records an SDK
 * that calls `fetch` itself, such as openai-node.
 */
@Injectable()
export class ShippingClient {
  constructor(private readonly self: SelfUrl) {}

  async quoteFor(productId: number): Promise<ShippingQuote> {
    const response = await fetch(
      this.self.to(`/warehouse/shipping/${productId}`),
      { headers: { accept: 'application/json' } },
    );
    if (response.status === 404) {
      throw new NotFoundException(`The warehouse has no product ${productId}`);
    }
    return (await response.json()) as ShippingQuote;
  }
}
