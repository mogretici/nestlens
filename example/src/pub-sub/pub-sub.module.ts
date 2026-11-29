import { Global, Module } from '@nestjs/common';
import { PubSub } from 'graphql-subscriptions';
import type { Order } from '../orders/order.entity';
import type { User } from '../users/user.entity';

/** What each subscription trigger carries, keyed by the field it resolves. */
export type SubscriptionEvents = {
  userCreated: { userCreated: User };
  orderCreated: { orderCreated: Order };
  orderStatusChanged: { orderStatusChanged: Order };
};

export class AppPubSub extends PubSub<SubscriptionEvents> {}

@Global()
@Module({
  providers: [{ provide: AppPubSub, useValue: new AppPubSub() }],
  exports: [AppPubSub],
})
export class PubSubModule {}
