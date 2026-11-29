import { Injectable } from '@nestjs/common';
import { InjectDataSource } from '@nestjs/typeorm';
import type { DataSource, EntitySubscriberInterface } from 'typeorm';

/**
 * The TypeORM entity subscriber the model watcher records.
 *
 * TypeORM calls a subscriber only once it is on the DataSource, and one listed
 * in the DataSource's `subscribers` option is an instance TypeORM builds for
 * itself — not the provider NestLens is handed. So this one is a provider that
 * adds itself, the way the NestJS documentation registers a subscriber, and the
 * instance NestLens wraps is the one TypeORM calls.
 *
 * The watcher wraps the hooks that exist, so each is declared. They do nothing
 * else in this application.
 */
@Injectable()
export class ModelEventsSubscriber implements EntitySubscriberInterface {
  constructor(@InjectDataSource() dataSource: DataSource) {
    dataSource.subscribers.push(this);
  }

  afterLoad(): void {}

  beforeInsert(): void {}

  afterInsert(): void {}

  beforeUpdate(): void {}

  afterUpdate(): void {}

  beforeRemove(): void {}

  afterRemove(): void {}
}
