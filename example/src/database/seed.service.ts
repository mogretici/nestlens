import { Injectable, Logger, OnModuleInit } from '@nestjs/common';
import { InjectDataSource } from '@nestjs/typeorm';
import type { DataSource } from 'typeorm';
import { Order } from '../orders/order.entity';
import { Comment } from '../posts/comment.entity';
import { Post } from '../posts/post.entity';
import { Product } from '../products/product.entity';
import { User } from '../users/user.entity';

/** The data every start begins with. */
@Injectable()
export class SeedService implements OnModuleInit {
  private readonly logger = new Logger(SeedService.name);

  constructor(@InjectDataSource() private readonly dataSource: DataSource) {}

  async onModuleInit(): Promise<void> {
    await this.dataSource.transaction(async (manager) => {
      const [alice, bob, charlie] = await manager.save(User, [
        {
          name: 'Alice',
          email: 'alice@example.com',
          role: 'admin',
          phone: '+15550100001',
        },
        {
          name: 'Bob',
          email: 'bob@example.com',
          role: 'member',
          phone: '+15550100002',
        },
        {
          name: 'Charlie',
          email: 'charlie@example.com',
          role: 'member',
          phone: null,
        },
      ]);

      const [hello, graphql, nest] = await manager.save(Post, [
        {
          title: 'Hello World',
          content: 'First post content',
          authorId: alice.id,
        },
        {
          title: 'GraphQL is awesome',
          content: 'Second post content',
          authorId: bob.id,
        },
        {
          title: 'NestJS rocks',
          content: 'Third post content',
          authorId: charlie.id,
        },
      ]);

      await manager.save(Comment, [
        { text: 'Welcome!', postId: hello.id },
        { text: 'Agreed, schemas first.', postId: graphql.id },
        { text: 'Resolvers all the way down.', postId: graphql.id },
        { text: 'Modules make it click.', postId: nest.id },
      ]);

      const [widget, gadget, doohickey, gizmo] = await manager.save(Product, [
        { name: 'Widget', price: 29.99, stock: 100, category: 'tools' },
        { name: 'Gadget', price: 49.99, stock: 50, category: 'electronics' },
        { name: 'Doohickey', price: 19.99, stock: 200, category: 'tools' },
        { name: 'Gizmo', price: 99.99, stock: 3, category: 'electronics' },
      ]);

      // Eleven items in all: `orders { items { product } }` resolves a product
      // per item, one SELECT each, which passes the GraphQL watcher's N+1
      // threshold of ten on the seed alone.
      await manager.save(Order, [
        {
          total: 129.96,
          status: 'pending',
          userId: alice.id,
          items: [
            { quantity: 2, productId: widget.id },
            { quantity: 1, productId: gadget.id },
            { quantity: 1, productId: doohickey.id },
          ],
        },
        {
          total: 199.95,
          status: 'shipped',
          userId: bob.id,
          items: [
            { quantity: 3, productId: gadget.id },
            { quantity: 1, productId: doohickey.id },
            { quantity: 1, productId: widget.id },
          ],
        },
        {
          total: 69.97,
          status: 'delivered',
          userId: charlie.id,
          items: [
            { quantity: 1, productId: widget.id },
            { quantity: 2, productId: doohickey.id },
          ],
        },
        {
          total: 179.97,
          status: 'delivered',
          userId: alice.id,
          items: [
            { quantity: 1, productId: gizmo.id },
            { quantity: 1, productId: gadget.id },
            { quantity: 1, productId: widget.id },
          ],
        },
      ]);
    });

    this.logger.log('Seeded users, posts, products and orders');
  }
}
