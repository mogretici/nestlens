import { CACHE_MANAGER } from '@nestjs/cache-manager';
import {
  ConflictException,
  Inject,
  Injectable,
  Logger,
  NotFoundException,
} from '@nestjs/common';
import { EventEmitter2 } from '@nestjs/event-emitter';
import { InjectRepository } from '@nestjs/typeorm';
import type { Cache } from 'cache-manager';
import { QueryFailedError, Repository } from 'typeorm';
import { AppPubSub } from '../pub-sub/pub-sub.module';
import { CreateUserInput } from './dto/create-user.input';
import { UpdateUserInput } from './dto/update-user.input';
import { UserCreatedEvent } from './user-created.event';
import { User } from './user.entity';

const USER_TTL_MS = 30_000;

const userCacheKey = (id: number): string => `user:${id}`;

/** SQLite's answer to a second row with the same unique value. */
const isUniqueViolation = (error: unknown): boolean =>
  error instanceof QueryFailedError &&
  error.message.includes('UNIQUE constraint failed');

@Injectable()
export class UsersService {
  private readonly logger = new Logger(UsersService.name);

  constructor(
    @InjectRepository(User) private readonly users: Repository<User>,
    @Inject(CACHE_MANAGER) private readonly cache: Cache,
    private readonly events: EventEmitter2,
    private readonly pubSub: AppPubSub,
  ) {}

  findAll(): Promise<User[]> {
    this.logger.log('Fetching all users');
    return this.users.find({ order: { id: 'ASC' } });
  }

  /** A user through the cache: a miss reads the database and fills it. */
  async findOne(id: number): Promise<User> {
    this.logger.log(`Fetching user ${id}`);
    const key = userCacheKey(id);
    const cached = await this.cache.get<User>(key);
    if (cached) return cached;

    const user = await this.users.findOneBy({ id });
    if (!user) throw new NotFoundException(`There is no user ${id}`);

    await this.cache.set(key, user, USER_TTL_MS);
    return user;
  }

  async create(input: CreateUserInput): Promise<User> {
    this.logger.log(`Creating user: ${input.name}`);
    const user = await this.users
      .save(this.users.create(input))
      .catch((error: unknown) => {
        if (isUniqueViolation(error)) {
          throw new ConflictException(`${input.email} is already registered`);
        }
        throw error;
      });

    await this.events.emitAsync('user.created', new UserCreatedEvent(user));
    await this.pubSub.publish('userCreated', { userCreated: user });
    return user;
  }

  async update(id: number, changes: UpdateUserInput): Promise<User> {
    const user = await this.users.findOneBy({ id });
    if (!user) throw new NotFoundException(`There is no user ${id}`);

    const saved = await this.users.save(this.users.merge(user, changes));
    await this.cache.del(userCacheKey(id));
    return saved;
  }

  async remove(id: number): Promise<void> {
    const { affected } = await this.users.delete({ id });
    if (!affected) throw new NotFoundException(`There is no user ${id}`);
    await this.cache.del(userCacheKey(id));
  }
}
