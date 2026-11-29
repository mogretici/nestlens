import { Module } from '@nestjs/common';
import { TypeOrmModule } from '@nestjs/typeorm';
import { Product } from '../products/product.entity';
import { User } from '../users/user.entity';
import { ORDER_COMMAND_HANDLERS } from './commands/handlers';
import { ORDER_EVENT_HANDLERS } from './events/order-shipped.event';
import { OrderEventsListener } from './order-events.listener';
import { OrderItem } from './order-item.entity';
import { Order } from './order.entity';
import { OrdersController } from './orders.controller';
import { OrderItemsResolver, OrdersResolver } from './orders.resolver';
import { OrdersService } from './orders.service';
import { ORDER_QUERY_HANDLERS } from './queries/handlers';

@Module({
  imports: [TypeOrmModule.forFeature([Order, OrderItem, Product, User])],
  controllers: [OrdersController],
  providers: [
    OrdersService,
    OrdersResolver,
    OrderItemsResolver,
    OrderEventsListener,
    ...ORDER_COMMAND_HANDLERS,
    ...ORDER_QUERY_HANDLERS,
    ...ORDER_EVENT_HANDLERS,
  ],
  exports: [OrdersService],
})
export class OrdersModule {}
