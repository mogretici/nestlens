import { Module } from '@nestjs/common';
import { TypeOrmModule } from '@nestjs/typeorm';
import { User } from '../users/user.entity';
import { Comment } from './comment.entity';
import { Post } from './post.entity';
import { PostsResolver } from './posts.resolver';

@Module({
  imports: [TypeOrmModule.forFeature([Post, Comment, User])],
  providers: [PostsResolver],
})
export class PostsModule {}
