import { Module } from '@nestjs/common';
import { TypeOrmModule } from '@nestjs/typeorm';
import { Order } from '../orders/order.entity';
import { Product } from '../products/product.entity';
import { ProductsModule } from '../products/products.module';
import { MaintenanceTasks } from './maintenance.tasks';

@Module({
  imports: [TypeOrmModule.forFeature([Order, Product]), ProductsModule],
  providers: [MaintenanceTasks],
})
export class MaintenanceModule {}
