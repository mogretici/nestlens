import { Module } from '@nestjs/common';
import { TypeOrmModule } from '@nestjs/typeorm';
import { NESTLENS_MODEL_SUBSCRIBER } from 'nestlens';
import { ModelEventsSubscriber } from './model-events.subscriber';
import { SeedService } from './seed.service';

/**
 * An in-memory SQLite database through TypeORM, seeded at startup.
 *
 * In memory so every start is the same data: the Playwright suite and the
 * documentation's screenshots run against a fresh process and expect what the
 * seed writes. The query watcher finds the DataSource by itself; the model
 * watcher records the entity subscriber handed to it below.
 */
@Module({
  imports: [
    TypeOrmModule.forRoot({
      type: 'better-sqlite3',
      database: ':memory:',
      autoLoadEntities: true,
      synchronize: true,
    }),
  ],
  providers: [
    SeedService,
    ModelEventsSubscriber,
    { provide: NESTLENS_MODEL_SUBSCRIBER, useExisting: ModelEventsSubscriber },
  ],
})
export class DatabaseModule {}
