import { InjectRepository } from '@nestjs/typeorm';
import {
  MessageBody,
  SubscribeMessage,
  WebSocketGateway,
  WsException,
} from '@nestjs/websockets';
import { Repository } from 'typeorm';
import { Product } from '../products/product.entity';

export interface StockUpdate {
  productId: number;
  stock: number;
}

/**
 * Live stock over Socket.IO, on the `/stock` namespace of the HTTP server.
 * NestLens records each message, the acknowledgement it answered with, and
 * the exception a refused reservation throws.
 */
@WebSocketGateway({ namespace: 'stock' })
export class StockGateway {
  constructor(
    @InjectRepository(Product) private readonly products: Repository<Product>,
  ) {}

  @SubscribeMessage('stock.watch')
  async watch(
    @MessageBody() body: { productId: number },
  ): Promise<StockUpdate> {
    const product = await this.products.findOneBy({ id: body.productId });
    if (!product) throw new WsException(`No product ${body.productId}`);

    return { productId: product.id, stock: product.stock };
  }

  @SubscribeMessage('stock.reserve')
  reserve(): never {
    throw new WsException('Reservations are closed for the night');
  }
}
