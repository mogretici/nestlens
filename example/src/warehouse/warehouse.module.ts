import { Module } from '@nestjs/common';
import { TypeOrmModule } from '@nestjs/typeorm';
import { Product } from '../products/product.entity';
import { InventoryClient } from './inventory.client';
import { ShippingClient } from './shipping.client';
import { WarehouseController } from './warehouse.controller';
import { WebhooksController } from './webhooks.controller';

@Module({
  imports: [TypeOrmModule.forFeature([Product])],
  controllers: [WarehouseController, WebhooksController],
  providers: [InventoryClient, ShippingClient],
  exports: [InventoryClient, ShippingClient],
})
export class WarehouseModule {}
