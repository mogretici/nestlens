import type { Order } from './order.entity';

export class OrderCreatedEvent {
  constructor(public readonly order: Order) {}
}

export class OrderStatusChangedEvent {
  constructor(public readonly order: Order) {}
}
