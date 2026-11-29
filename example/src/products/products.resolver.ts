import { Logger } from '@nestjs/common';
import { Args, ID, Int, Mutation, Query, Resolver } from '@nestjs/graphql';
import { UpdateProductInput } from './dto/update-product.input';
import { Product } from './product.entity';
import { ProductsService } from './products.service';

@Resolver(() => Product)
export class ProductsResolver {
  private readonly logger = new Logger(ProductsResolver.name);

  constructor(private readonly products: ProductsService) {}

  @Query(() => [Product], { name: 'products' })
  findAll(
    @Args('category', { nullable: true }) category?: string,
    @Args('limit', { type: () => Int, nullable: true }) limit?: number,
  ): Promise<Product[]> {
    this.logger.log(
      `Fetching products (category: ${category}, limit: ${limit})`,
    );
    return this.products.findAll(category, limit);
  }

  @Mutation(() => Product)
  updateProduct(
    @Args('id', { type: () => ID }) id: string,
    @Args('input') input: UpdateProductInput,
  ): Promise<Product> {
    this.logger.log(`Updating product ${id}`);
    return this.products.update(Number(id), input);
  }
}
