import {
  Body,
  Controller,
  Get,
  Param,
  ParseIntPipe,
  Post,
  Query,
} from '@nestjs/common';
import { ApiOperation, ApiTags } from '@nestjs/swagger';
import { InventoryClient } from '../warehouse/inventory.client';
import { ShippingClient } from '../warehouse/shipping.client';
import type {
  ShippingQuote,
  StockLevel,
} from '../warehouse/warehouse.controller';
import { ImportProductsInput } from './dto/import-products.input';
import { ImportResult, ProductImportService } from './product-import.service';
import { Product } from './product.entity';
import { ProductsService } from './products.service';

@ApiTags('products')
@Controller('products')
export class ProductsController {
  constructor(
    private readonly products: ProductsService,
    private readonly importer: ProductImportService,
    private readonly inventory: InventoryClient,
    private readonly shipping: ShippingClient,
  ) {}

  @Get()
  @ApiOperation({ summary: 'List products' })
  findAll(@Query('category') category?: string): Promise<Product[]> {
    return this.products.findAll(category);
  }

  @Get(':id')
  @ApiOperation({ summary: 'A product, through the cache' })
  findOne(@Param('id', ParseIntPipe) id: number): Promise<Product> {
    return this.products.view(id);
  }

  @Get(':id/stock')
  @ApiOperation({ summary: "The warehouse's stock, asked over HTTP" })
  stock(@Param('id', ParseIntPipe) id: number): Promise<StockLevel> {
    return this.inventory.stockOf(id);
  }

  @Get(':id/shipping')
  @ApiOperation({ summary: 'A shipping quote, asked with the global fetch' })
  shippingQuote(@Param('id', ParseIntPipe) id: number): Promise<ShippingQuote> {
    return this.shipping.quoteFor(id);
  }

  @Post('import')
  @ApiOperation({ summary: 'Import product rows, keeping the valid ones' })
  import(@Body() body: ImportProductsInput): Promise<ImportResult> {
    return this.importer.process('product-import', body.rows, {
      batchSize: body.rows.length,
    });
  }
}
