import { IQueryHandler, QueryHandler } from '@nestjs/cqrs';
import type { Order } from '../order.entity';
import { OrdersService } from '../orders.service';
import { GetOrderQuery } from './get-order.query';

@QueryHandler(GetOrderQuery)
export class GetOrderHandler implements IQueryHandler<GetOrderQuery> {
  constructor(private readonly orders: OrdersService) {}

  execute({ orderId }: GetOrderQuery): Promise<Order> {
    return this.orders.findOne(orderId);
  }
}

export const ORDER_QUERY_HANDLERS = [GetOrderHandler];
