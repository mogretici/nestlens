/**
 * Parameters masked by their column, on the SQL TypeORM 1.x really writes —
 * not on statements written for the test. better-sqlite3, in memory.
 */
import { describe, it, expect, beforeAll, afterAll } from 'vitest';
import { Module } from '@nestjs/common';
import { Test, TestingModule } from '@nestjs/testing';
import { Column, Entity, In, PrimaryGeneratedColumn, Repository } from 'typeorm';
import { InjectRepository, TypeOrmModule } from '@nestjs/typeorm';
import { NestLensModule } from '../../../nestlens.module';
import { CollectorService } from '../../../core/collector.service';
import { STORAGE } from '../../../core/storage';

@Entity()
class Account {
  @PrimaryGeneratedColumn()
  id!: number;

  @Column()
  email!: string;

  @Column()
  passwordHash!: string;

  @Column()
  displayName!: string;
}

@Module({
  imports: [
    NestLensModule.forRoot({
      enabled: true,
      security: { dataMasking: { sensitiveParams: ['email'] } },
      watchers: { query: { enabled: true, captureParameters: true } },
    }),
    TypeOrmModule.forRoot({
      type: 'better-sqlite3',
      database: ':memory:',
      entities: [Account],
      synchronize: true,
    }),
    TypeOrmModule.forFeature([Account]),
  ],
})
class AccountsModule {
  constructor(@InjectRepository(Account) public readonly accounts: Repository<Account>) {}
}

const HASH = '$2b$10$abcdefghijklmnopqrstuv';
const EMAIL = 'ada@example.com';

describe('query parameters masked by column, through TypeORM', () => {
  let moduleRef: TestingModule;
  let recorded: { query: string; parameters?: unknown[] }[];

  beforeAll(async () => {
    moduleRef = await Test.createTestingModule({ imports: [AccountsModule] }).compile();
    await moduleRef.init();
    const { accounts } = moduleRef.get(AccountsModule);

    const saved = await accounts.save({ email: EMAIL, passwordHash: HASH, displayName: 'Ada' });
    await accounts.findOneBy({ email: EMAIL });
    await accounts.update({ id: saved.id }, { passwordHash: `${HASH}x`, displayName: 'Ada L' });
    await accounts.findBy({ email: In([EMAIL, 'grace@example.com']) });

    await (moduleRef.get(CollectorService) as unknown as { flush: () => Promise<void> }).flush();
    const storage = moduleRef.get(STORAGE) as unknown as {
      find: (filter: { type: string; limit: number }) => Promise<{ payload: unknown }[]>;
    };
    recorded = (await storage.find({ type: 'query', limit: 100 })).map(
      (entry) => entry.payload as { query: string; parameters?: unknown[] },
    );
  });

  afterAll(async () => {
    await moduleRef?.close();
  });

  const withValues = (): { query: string; parameters?: unknown[] }[] =>
    recorded.filter(({ parameters }) => Array.isArray(parameters) && parameters.length > 0);

  it('stores no email and no password hash anywhere', () => {
    expect(withValues().length).toBeGreaterThanOrEqual(4);
    const stored = JSON.stringify(recorded);
    expect(stored).not.toContain(EMAIL);
    expect(stored).not.toContain(HASH);
  });

  it('keeps the values of the other columns', () => {
    const insert = withValues().find(({ query }) => query.startsWith('INSERT'));
    const update = withValues().find(({ query }) => query.startsWith('UPDATE'));

    expect(insert?.parameters).toContain('Ada');
    expect(update?.parameters).toContain('Ada L');
  });
});
