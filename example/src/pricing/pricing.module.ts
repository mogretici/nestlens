import { Module } from '@nestjs/common';
import { ClientsModule, Transport } from '@nestjs/microservices';
import { TypeOrmModule } from '@nestjs/typeorm';
import { Product } from '../products/product.entity';
import { microservicePort, PRICING_CLIENT } from './pricing.constants';
import { PricingHttpController } from './pricing-http.controller';
import { PricingController } from './pricing.controller';
import { StockGateway } from './stock.gateway';

/**
 * A microservice and a gateway, both recorded with nothing but
 * `watchers.message` and `watchers.websocket` switched on.
 */
@Module({
  imports: [
    TypeOrmModule.forFeature([Product]),
    ClientsModule.registerAsync([
      {
        name: PRICING_CLIENT,
        useFactory: () => ({
          transport: Transport.TCP,
          options: { host: '127.0.0.1', port: microservicePort() },
        }),
      },
    ]),
  ],
  controllers: [PricingController, PricingHttpController],
  providers: [StockGateway],
})
export class PricingModule {}
