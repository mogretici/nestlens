import {
  Controller,
  Get,
  NotFoundException,
  Param,
  ParseIntPipe,
} from '@nestjs/common';
import { ApiOperation, ApiTags } from '@nestjs/swagger';
import { InjectRepository } from '@nestjs/typeorm';
import { Repository } from 'typeorm';
import { Product } from '../products/product.entity';

export interface StockLevel {
  productId: number;
  available: number;
  warehouse: string;
}

/**
 * The warehouse's stock API.
 *
 * In a real deployment this is another service; here it is served by the same
 * process so that `InventoryClient` has something on localhost to call.
 */
@ApiTags('warehouse')
@Controller('warehouse')
export class WarehouseController {
  constructor(
    @InjectRepository(Product) private readonly products: Repository<Product>,
  ) {}

  @Get('stock/:productId')
  @ApiOperation({ summary: "The warehouse's stock level for a product" })
  async stock(
    @Param('productId', ParseIntPipe) productId: number,
  ): Promise<StockLevel> {
    const product = await this.products.findOneBy({ id: productId });
    if (!product) {
      throw new NotFoundException(`The warehouse has no product ${productId}`);
    }
    return { productId, available: product.stock, warehouse: 'eu-central' };
  }
}
