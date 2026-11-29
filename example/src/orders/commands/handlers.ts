import { CommandHandler, EventBus, ICommandHandler } from '@nestjs/cqrs';
import { OrderShippedEvent } from '../events/order-shipped.event';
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
  constructor(
    private readonly orders: OrdersService,
    private readonly events: EventBus,
  ) {}

  async execute({ orderId }: ShipOrderCommand): Promise<Order> {
    const order = await this.orders.changeStatus(orderId, 'pending', 'shipped');
    this.events.publish(new OrderShippedEvent(order.id));
    return order;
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
