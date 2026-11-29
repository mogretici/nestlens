import { Module } from '@nestjs/common';
import { TypeOrmModule } from '@nestjs/typeorm';
import { Product } from '../products/product.entity';
import { User } from '../users/user.entity';
import { ORDER_COMMAND_HANDLERS } from './commands/handlers';
import { OrderEventsListener } from './order-events.listener';
import { OrderItem } from './order-item.entity';
import { Order } from './order.entity';
import { OrdersController } from './orders.controller';
import { OrderItemsResolver, OrdersResolver } from './orders.resolver';
import { OrdersService } from './orders.service';

@Module({
  imports: [TypeOrmModule.forFeature([Order, OrderItem, Product, User])],
  controllers: [OrdersController],
  providers: [
    OrdersService,
    OrdersResolver,
    OrderItemsResolver,
    OrderEventsListener,
    ...ORDER_COMMAND_HANDLERS,
  ],
  exports: [OrdersService],
})
export class OrdersModule {}
