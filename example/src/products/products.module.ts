import { Module } from '@nestjs/common';
import { TypeOrmModule } from '@nestjs/typeorm';
import { NESTLENS_BATCH_PROCESSOR } from 'nestlens';
import { WarehouseModule } from '../warehouse/warehouse.module';
import { ProductImportService } from './product-import.service';
import { Product } from './product.entity';
import { ProductsController } from './products.controller';
import { ProductsResolver } from './products.resolver';
import { ProductsService } from './products.service';

@Module({
  imports: [TypeOrmModule.forFeature([Product]), WarehouseModule],
  controllers: [ProductsController],
  providers: [
    ProductsResolver,
    ProductsService,
    ProductImportService,
    { provide: NESTLENS_BATCH_PROCESSOR, useExisting: ProductImportService },
  ],
  exports: [ProductsService],
})
export class ProductsModule {}
