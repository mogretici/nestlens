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
import { Post } from '../posts/post.entity';
import { AppPubSub } from '../pub-sub/pub-sub.module';
import { CreateUserInput } from './dto/create-user.input';
import { User } from './user.entity';
import { UsersService } from './users.service';

@Resolver(() => User)
export class UsersResolver {
  constructor(
    private readonly usersService: UsersService,
    private readonly pubSub: AppPubSub,
    @InjectRepository(Post) private readonly posts: Repository<Post>,
  ) {}

  @Query(() => [User], { name: 'users' })
  findAll(): Promise<User[]> {
    return this.usersService.findAll();
  }

  @Query(() => User, { name: 'user' })
  findOne(@Args('id', { type: () => ID }) id: string): Promise<User> {
    return this.usersService.findOne(Number(id));
  }

  @Mutation(() => User)
  createUser(
    @Args('createUserInput') createUserInput: CreateUserInput,
  ): Promise<User> {
    return this.usersService.create(createUserInput);
  }

  /** One query per user: the N+1 the GraphQL watcher points out. */
  @ResolveField('posts', () => [Post], { nullable: true })
  postsOf(@Parent() user: User): Promise<Post[]> {
    return this.posts.findBy({ authorId: user.id });
  }

  @Subscription(() => User)
  userCreated(): AsyncIterableIterator<SubscriptionPayload> {
    return this.pubSub.asyncIterableIterator('userCreated');
  }
}

type SubscriptionPayload = { userCreated: User };
