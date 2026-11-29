import { Command } from '@nestjs/cqrs';
import type { Order } from '../order.entity';

export class PlaceOrderCommand extends Command<Order> {
  constructor(
    public readonly productIds: readonly number[],
    public readonly userId: number | null,
  ) {
    super();
  }
}
