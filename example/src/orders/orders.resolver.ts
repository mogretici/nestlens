import { Logger } from '@nestjs/common';
import { CommandBus } from '@nestjs/cqrs';
import {
  Args,
  ID,
  Mutation,
  Parent,
  Query,
  ResolveField,
  Resolver,
  Subscription,
} from '@nestjs/graphql';
import { InjectRepository } from '@nestjs/typeorm';
import { Repository } from 'typeorm';
import { Product } from '../products/product.entity';
import { AppPubSub } from '../pub-sub/pub-sub.module';
import { PlaceOrderCommand } from './commands/place-order.command';
import { OrderItem } from './order-item.entity';
import { Order } from './order.entity';
import { OrdersService } from './orders.service';

@Resolver(() => Order)
export class OrdersResolver {
  private readonly logger = new Logger(OrdersResolver.name);

  constructor(
    private readonly orders: OrdersService,
    private readonly commands: CommandBus,
    private readonly pubSub: AppPubSub,
  ) {}

  @Query(() => [Order], { name: 'orders' })
  findAll(
    @Args('userId', { type: () => ID, nullable: true }) userId?: string,
  ): Promise<Order[]> {
    this.logger.log(`Fetching orders for user ${userId}`);
    return this.orders.findAll(
      userId === undefined ? undefined : Number(userId),
    );
  }

  @Mutation(() => Boolean)
  deleteOrder(@Args('id', { type: () => ID }) id: string): Promise<boolean> {
    this.logger.log(`Deleting order ${id}`);
    return this.orders.remove(Number(id));
  }

  @Mutation(() => Order)
  placeOrder(
    @Args('items', { type: () => [ID] }) items: string[],
    @Args('userId', { type: () => ID, nullable: true }) userId?: string,
  ): Promise<Order> {
    this.logger.log(`Placing order with items: ${items.join(', ')}`);
    return this.commands.execute(
      new PlaceOrderCommand(
        items.map(Number),
        userId === undefined ? null : Number(userId),
      ),
    );
  }

  @Subscription(() => Order, {
    resolve: (value: { orderCreated: Order }) => value.orderCreated,
  })
  orderCreated(): AsyncIterableIterator<{ orderCreated: Order }> {
    return this.pubSub.asyncIterableIterator('orderCreated');
  }

  @Subscription(() => Order, {
    resolve: (value: { orderStatusChanged: Order }) => value.orderStatusChanged,
  })
  orderStatusChanged(): AsyncIterableIterator<{ orderStatusChanged: Order }> {
    return this.pubSub.asyncIterableIterator('orderStatusChanged');
  }
}

@Resolver(() => OrderItem)
export class OrderItemsResolver {
  constructor(
    @InjectRepository(Product) private readonly products: Repository<Product>,
  ) {}

  /**
   * One SELECT per item, on purpose: `orders { items { product } }` repeats the
   * same statement with a different id, which is what N+1 detection is for.
   */
  @ResolveField('product', () => Product, { nullable: true })
  product(@Parent() item: OrderItem): Promise<Product | null> {
    return this.products.findOneBy({ id: item.productId });
  }
}
