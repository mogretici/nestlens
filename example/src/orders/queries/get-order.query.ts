import { Query } from '@nestjs/cqrs';
import type { Order } from '../order.entity';

export class GetOrderQuery extends Query<Order> {
  constructor(public readonly orderId: number) {
    super();
  }
}
