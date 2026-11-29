import { Field, Float, ID, Int, ObjectType } from '@nestjs/graphql';
import { Column, Entity, PrimaryGeneratedColumn } from 'typeorm';

@ObjectType()
@Entity('products')
export class Product {
  @Field(() => ID)
  @PrimaryGeneratedColumn()
  id!: number;

  @Field()
  @Column({ unique: true })
  name!: string;

  @Field(() => Float)
  @Column('real')
  price!: number;

  @Field(() => Int)
  @Column('integer')
  stock!: number;

  @Field(() => String, { nullable: true })
  @Column({ type: 'varchar', nullable: true })
  category!: string | null;
}
