import {
  BadRequestException,
  ConflictException,
  Injectable,
  Logger,
  NotFoundException,
} from '@nestjs/common';
import { EventEmitter2 } from '@nestjs/event-emitter';
import { InjectDataSource, InjectRepository } from '@nestjs/typeorm';
import { DataSource, In, Repository } from 'typeorm';
import { Product } from '../products/product.entity';
import { AppPubSub } from '../pub-sub/pub-sub.module';
import { OrderCreatedEvent, OrderStatusChangedEvent } from './order-events';
import { OrderItem } from './order-item.entity';
import { Order, OrderStatus } from './order.entity';

const cents = (amount: number): number => Math.round(amount * 100);

@Injectable()
export class OrdersService {
  private readonly logger = new Logger(OrdersService.name);

  constructor(
    @InjectRepository(Order) private readonly orders: Repository<Order>,
    @InjectDataSource() private readonly dataSource: DataSource,
    private readonly events: EventEmitter2,
    private readonly pubSub: AppPubSub,
  ) {}

  findAll(userId?: number): Promise<Order[]> {
    return this.orders.find({
      where: userId === undefined ? {} : { userId },
      relations: { items: true },
      order: { id: 'ASC' },
    });
  }

  /**
   * Every order line with its product's name, each product read on its own:
   * one SELECT per line, on purpose. It is the loop an N+1 is made of, and
   * what the query watcher's N+1 detection points out; `findOne` reads the
   * same thing in one statement, with a join.
   */
  async lines(): Promise<{ orderId: number; product: string | null }[]> {
    const items = await this.dataSource
      .getRepository(OrderItem)
      .find({ order: { id: 'ASC' } });
    const products = this.dataSource.getRepository(Product);
    const lines: { orderId: number; product: string | null }[] = [];
    for (const item of items) {
      const product = await products.findOneBy({ id: item.productId });
      lines.push({ orderId: item.orderId, product: product?.name ?? null });
    }
    return lines;
  }

  async findOne(id: number): Promise<Order> {
    const order = await this.orders.findOne({
      where: { id },
      relations: { items: { product: true }, user: true },
    });
    if (!order) throw new NotFoundException(`There is no order ${id}`);
    return order;
  }

  /**
   * One of each product, the stock taken in the same transaction.
   *
   * The stock update is guarded in SQL (`stock > 0`), so two orders for the
   * last item cannot both succeed.
   */
  async place(
    productIds: readonly number[],
    userId: number | null,
  ): Promise<Order> {
    if (productIds.length === 0) {
      throw new BadRequestException('An order needs at least one product');
    }

    const order = await this.dataSource.transaction(async (manager) => {
      const unique = [...new Set(productIds)];
      const products = await manager.findBy(Product, { id: In(unique) });
      const missing = unique.filter((id) => !products.some((p) => p.id === id));
      if (missing.length > 0) {
        throw new NotFoundException(
          `There is no product ${missing.join(', ')}`,
        );
      }

      for (const id of productIds) {
        const { affected } = await manager
          .createQueryBuilder()
          .update(Product)
          .set({ stock: () => 'stock - 1' })
          .where('id = :id AND stock > 0', { id })
          .execute();
        if (!affected) {
          throw new ConflictException(`Product ${id} is out of stock`);
        }
      }

      const priceOf = new Map(products.map((p) => [p.id, p.price]));
      const total =
        productIds.reduce((sum, id) => sum + cents(priceOf.get(id) ?? 0), 0) /
        100;

      return manager.save(
        manager.create(Order, {
          total,
          status: 'pending',
          userId,
          items: productIds.map((productId) => ({ quantity: 1, productId })),
        }),
      );
    });

    this.logger.log(`Order ${order.id} placed: ${productIds.length} item(s)`);
    await this.events.emitAsync('order.created', new OrderCreatedEvent(order));
    await this.pubSub.publish('orderCreated', { orderCreated: order });
    return order;
  }

  /** Moves an order on from `from`; a cancelled order's items go back on the shelf. */
  async changeStatus(
    id: number,
    from: OrderStatus,
    to: OrderStatus,
  ): Promise<Order> {
    await this.dataSource.transaction(async (manager) => {
      const { affected } = await manager.update(
        Order,
        { id, status: from },
        { status: to },
      );
      if (!affected) {
        const exists = await manager.existsBy(Order, { id });
        if (!exists) throw new NotFoundException(`There is no order ${id}`);
        throw new ConflictException(`Order ${id} is not ${from}`);
      }

      if (to !== 'cancelled') return;
      const items = await manager.findBy(OrderItem, { orderId: id });
      for (const item of items) {
        await manager.increment(
          Product,
          { id: item.productId },
          'stock',
          item.quantity,
        );
      }
    });

    const order = await this.findOne(id);
    this.logger.log(`Order ${id}: ${from} -> ${to}`);
    await this.events.emitAsync(
      `order.${to}`,
      new OrderStatusChangedEvent(order),
    );
    return order;
  }

  async remove(id: number): Promise<boolean> {
    const { affected } = await this.orders.delete({ id });
    return Boolean(affected);
  }
}
