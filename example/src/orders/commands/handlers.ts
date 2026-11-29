import { CommandHandler, ICommandHandler } from '@nestjs/cqrs';
import type { Order } from '../order.entity';
import { OrdersService } from '../orders.service';
import {
  CancelOrderCommand,
  ShipOrderCommand,
} from './change-order-status.command';
import { PlaceOrderCommand } from './place-order.command';

@CommandHandler(PlaceOrderCommand)
export class PlaceOrderHandler implements ICommandHandler<PlaceOrderCommand> {
  constructor(private readonly orders: OrdersService) {}

  execute({ productIds, userId }: PlaceOrderCommand): Promise<Order> {
    return this.orders.place(productIds, userId);
  }
}

@CommandHandler(ShipOrderCommand)
export class ShipOrderHandler implements ICommandHandler<ShipOrderCommand> {
  constructor(private readonly orders: OrdersService) {}

  execute({ orderId }: ShipOrderCommand): Promise<Order> {
    return this.orders.changeStatus(orderId, 'pending', 'shipped');
  }
}

@CommandHandler(CancelOrderCommand)
export class CancelOrderHandler implements ICommandHandler<CancelOrderCommand> {
  constructor(private readonly orders: OrdersService) {}

  execute({ orderId }: CancelOrderCommand): Promise<Order> {
    return this.orders.changeStatus(orderId, 'pending', 'cancelled');
  }
}

export const ORDER_COMMAND_HANDLERS = [
  PlaceOrderHandler,
  ShipOrderHandler,
  CancelOrderHandler,
];
