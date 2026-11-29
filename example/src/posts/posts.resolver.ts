import { Logger } from '@nestjs/common';
import { Args, Parent, Query, ResolveField, Resolver } from '@nestjs/graphql';
import { InjectRepository } from '@nestjs/typeorm';
import { Repository } from 'typeorm';
import { User } from '../users/user.entity';
import { Comment } from './comment.entity';
import { Post } from './post.entity';

/** `%` and `_` mean something to LIKE; a search term means them literally. */
const escapeLike = (term: string): string => term.replace(/[\\%_]/g, '\\$&');

@Resolver(() => Post)
export class PostsResolver {
  private readonly logger = new Logger(PostsResolver.name);

  constructor(
    @InjectRepository(Post) private readonly posts: Repository<Post>,
    @InjectRepository(User) private readonly users: Repository<User>,
    @InjectRepository(Comment) private readonly comments: Repository<Comment>,
  ) {}

  @Query(() => [Post], { name: 'search' })
  search(@Args('term') term: string): Promise<Post[]> {
    this.logger.log(`Searching for: ${term}`);
    const pattern = `%${escapeLike(term)}%`;
    return this.posts
      .createQueryBuilder('post')
      .where("post.title LIKE :pattern ESCAPE '\\'", { pattern })
      .orWhere("post.content LIKE :pattern ESCAPE '\\'", { pattern })
      .orderBy('post.id')
      .getMany();
  }

  @ResolveField('author', () => User, { nullable: true })
  author(@Parent() post: Post): Promise<User | null> {
    return this.users.findOneBy({ id: post.authorId });
  }

  @ResolveField('comments', () => [Comment], { nullable: true })
  commentsOf(@Parent() post: Post): Promise<Comment[]> {
    return this.comments.findBy({ postId: post.id });
  }
}
