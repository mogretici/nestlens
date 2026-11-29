import { Command } from '@nestjs/cqrs';
import type { Order } from '../order.entity';

export class ShipOrderCommand extends Command<Order> {
  constructor(public readonly orderId: number) {
    super();
  }
}

export class CancelOrderCommand extends Command<Order> {
  constructor(public readonly orderId: number) {
    super();
  }
}
