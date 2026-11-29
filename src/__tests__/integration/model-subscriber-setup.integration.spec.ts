/**
 * The model watcher's TypeORM setup, as `docs/watchers/model.md` shows it.
 *
 * The watcher wraps the hooks of the subscriber provided under
 * `NESTLENS_MODEL_SUBSCRIBER`, and TypeORM calls a subscriber only once it is
 * on the DataSource. The page used to show the provider alone, so following
 * it recorded nothing; listing the class in the DataSource's `subscribers`
 * does not help either, as TypeORM then builds an instance of its own and the
 * one NestLens wrapped is never called. The subscriber adds itself, in its
 * constructor, the way the NestJS documentation registers one, and declares
 * every hook: the watcher wraps the hooks that exist, and times an insert,
 * update or removal from its `before` hook to its `after` hook.
 *
 * Real TypeORM 0.3 on better-sqlite3.
 *
 * Following AAA (Arrange-Act-Assert).
 */
import { describe, it, expect, afterEach } from 'vitest';
import { Injectable, Module, Type } from '@nestjs/common';
import { Test, TestingModule } from '@nestjs/testing';
import { InjectDataSource, TypeOrmModule } from '@nestjs/typeorm';
import {
  Column,
  DataSource,
  Entity,
  EntitySubscriberInterface,
  PrimaryGeneratedColumn,
} from 'typeorm';
import { NestLensModule } from '../../nestlens.module';
import { CollectorService } from '../../core/collector.service';
import { STORAGE } from '../../core/storage';
import { NESTLENS_MODEL_SUBSCRIBER } from '../../watchers/model.watcher';
import type { ModelEntry } from '../../types';

@Entity()
class Invoice {
  @PrimaryGeneratedColumn()
  id!: number;

  @Column()
  total!: number;
}

/** What the page shows now. */
@Injectable()
class SelfRegisteringSubscriber implements EntitySubscriberInterface {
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

/** What it used to show: a provider TypeORM never hears of. */
@Injectable()
class UnregisteredSubscriber implements EntitySubscriberInterface {
  afterLoad(): void {}
  beforeInsert(): void {}
  afterInsert(): void {}
  beforeUpdate(): void {}
  afterUpdate(): void {}
  beforeRemove(): void {}
  afterRemove(): void {}
}

const recorded = async (subscriber: Type<unknown>): Promise<ModelEntry['payload'][]> => {
  @Module({
    imports: [
      NestLensModule.forRoot({ watchers: { model: true } }),
      TypeOrmModule.forRoot({
        type: 'better-sqlite3',
        database: ':memory:',
        entities: [Invoice],
        synchronize: true,
      }),
    ],
    providers: [subscriber, { provide: NESTLENS_MODEL_SUBSCRIBER, useExisting: subscriber }],
  })
  class AppModule {
    constructor(@InjectDataSource() readonly dataSource: DataSource) {}
  }

  moduleRef = await Test.createTestingModule({ imports: [AppModule] }).compile();
  await moduleRef.init();
  const invoices = moduleRef.get(AppModule).dataSource.getRepository(Invoice);

  await invoices.save({ total: 12 });
  await invoices.find();

  await (moduleRef.get(CollectorService) as unknown as { flush: () => Promise<void> }).flush();
  const storage = moduleRef.get(STORAGE) as {
    find: (filter: { type: string; limit: number }) => Promise<ModelEntry[]>;
  };
  return (await storage.find({ type: 'model', limit: 10 })).map((entry) => entry.payload);
};

let moduleRef: TestingModule | undefined;

afterEach(async () => {
  await moduleRef?.close();
  moduleRef = undefined;
});

describe('the TypeORM model subscriber', () => {
  it('is recorded when it adds itself to the DataSource', async () => {
    const actions = (await recorded(SelfRegisteringSubscriber)).map(
      (p) => `${p.action} ${p.entity}`,
    );

    expect(actions).toEqual(expect.arrayContaining(['create Invoice', 'find Invoice']));
  });

  it('records nothing when it is only provided', async () => {
    expect(await recorded(UnregisteredSubscriber)).toEqual([]);
  });
});
