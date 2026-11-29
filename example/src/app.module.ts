import { ApolloDriver, ApolloDriverConfig } from '@nestjs/apollo';
import { CacheModule } from '@nestjs/cache-manager';
import { Module, ValidationPipe } from '@nestjs/common';
import { APP_PIPE } from '@nestjs/core';
import { CommandBus, CqrsModule } from '@nestjs/cqrs';
import { EventEmitter2, EventEmitterModule } from '@nestjs/event-emitter';
import { GraphQLModule } from '@nestjs/graphql';
import { ScheduleModule } from '@nestjs/schedule';
import {
  NESTLENS_COMMAND_BUS,
  NESTLENS_EVENT_EMITTER,
  NestLensModule,
} from 'nestlens';
import { AdminController } from './admin/admin.controller';
import { AppController } from './app.controller';
import { AppService } from './app.service';
import { AuthorizationModule } from './authorization/authorization.module';
import { DatabaseModule } from './database/database.module';
import { MailModule } from './mail/mail.module';
import { NotificationsModule } from './notifications/notifications.module';
import { OrdersModule } from './orders/orders.module';
import { PostsModule } from './posts/posts.module';
import { PricingModule } from './pricing/pricing.module';
import { ProductsModule } from './products/products.module';
import { PubSubModule } from './pub-sub/pub-sub.module';
import { RedisFeaturesModule } from './redis/redis-features.module';
import { redisUrl } from './redis/redis-url';
import { ReportsModule } from './reports/reports.module';
import { MaintenanceModule } from './schedule/maintenance.module';
import { StatusModule } from './status/status.module';
import { UsersModule } from './users/users.module';
import { ViewsModule } from './views/views.module';
import { HttpClientModule } from './warehouse/http-client.module';
import { WarehouseModule } from './warehouse/warehouse.module';

const REDIS_URL = redisUrl();

/**
 * Every watcher on. Each one records through the integration its documentation
 * describes — TypeORM, the cache manager, the event emitter, `HttpService`,
 * `@nestjs/schedule`, nodemailer, CQRS, BullMQ, ioredis, a TCP microservice and
 * a Socket.IO gateway — and the hosts that
 * need handing over are provided under NestLens's tokens in the module that
 * owns them. Job and Redis need `REDIS_URL`; without it they stay `waiting`.
 */
const nestLensModule = NestLensModule.forRoot({
  enabled: true,
  path: '/nestlens',
  // A request's page can send it again. Off by default in an application of
  // your own: a replay runs its code, side effects and all.
  replay: { enabled: true },
  watchers: {
    request: true,
    exception: true,
    log: true,
    // SQLite in memory answers in well under a millisecond, so the N+1 rule's
    // 50 ms default would never be reached here; five repeats are enough.
    query: { nPlusOne: { minTotalDuration: 0 } },
    model: true,
    cache: true,
    event: true,
    job: true,
    schedule: true,
    mail: true,
    httpClient: true,
    redis: true,
    notification: true,
    gate: true,
    batch: true,
    dump: true,
    command: true,
    view: true,
    message: true,
    websocket: true,
    graphql: {
      enabled: true,
      captureVariables: true,
      detectN1Queries: true,
      traceFieldResolvers: true,
      resolverTracingSampleRate: 1,
    },
  },
});

@Module({
  imports: [
    nestLensModule,
    // No plugin wiring: `watchers.graphql` registers NestLens's Apollo plugin as
    // a provider and Apollo discovers it, which is what the documentation
    // tells a reader to expect. The example is where that promise is exercised.
    GraphQLModule.forRoot<ApolloDriverConfig>({
      driver: ApolloDriver,
      autoSchemaFile: true,
      playground: true,
      subscriptions: {
        'graphql-ws': true,
      },
    }),
    CacheModule.register({ isGlobal: true, ttl: 60_000 }),
    EventEmitterModule.forRoot(),
    ScheduleModule.forRoot(),
    CqrsModule.forRoot(),
    PubSubModule,
    DatabaseModule,
    MailModule,
    HttpClientModule,
    ViewsModule,
    NotificationsModule,
    AuthorizationModule,
    UsersModule,
    PostsModule,
    ProductsModule,
    OrdersModule,
    WarehouseModule,
    PricingModule,
    ReportsModule,
    MaintenanceModule,
    StatusModule,
    ...(REDIS_URL ? [RedisFeaturesModule.forRoot(REDIS_URL)] : []),
  ],
  controllers: [AppController, AdminController],
  providers: [
    AppService,
    {
      provide: APP_PIPE,
      useValue: new ValidationPipe({ whitelist: true, transform: true }),
    },
    { provide: NESTLENS_EVENT_EMITTER, useExisting: EventEmitter2 },
    { provide: NESTLENS_COMMAND_BUS, useExisting: CommandBus },
  ],
})
export class AppModule {}
