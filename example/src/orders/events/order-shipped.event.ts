import { EventsHandler, IEventHandler } from '@nestjs/cqrs';
import { Logger } from '@nestjs/common';

/** Published on the CQRS EventBus once an order has shipped. */
export class OrderShippedEvent {
  constructor(public readonly orderId: number) {}
}

@EventsHandler(OrderShippedEvent)
export class OrderShippedHandler implements IEventHandler<OrderShippedEvent> {
  private readonly logger = new Logger(OrderShippedHandler.name);

  handle({ orderId }: OrderShippedEvent): void {
    this.logger.log(`Order #${orderId} left the warehouse`);
  }
}

export const ORDER_EVENT_HANDLERS = [OrderShippedHandler];
