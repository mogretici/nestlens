import {
  Body,
  Controller,
  ForbiddenException,
  Get,
  Header,
  Param,
  ParseIntPipe,
  Post,
  Query,
  Req,
  Res,
  UseGuards,
} from '@nestjs/common';
import { CommandBus, QueryBus } from '@nestjs/cqrs';
import { ApiOperation, ApiTags } from '@nestjs/swagger';
import {
  ArrayMaxSize,
  ArrayMinSize,
  IsArray,
  IsInt,
  IsOptional,
  Matches,
  Min,
} from 'class-validator';
import type { Request, Response } from 'express';
import { AbilityGuard, RequireAbility } from '../authorization/ability.guard';
import { AuthorizationService } from '../authorization/authorization.service';
import { CurrentUserResolver } from '../authorization/current-user.resolver';
import { ViewService } from '../views/view.service';
import {
  CancelOrderCommand,
  ShipOrderCommand,
} from './commands/change-order-status.command';
import { PlaceOrderCommand } from './commands/place-order.command';
import { Order } from './order.entity';
import { OrdersService } from './orders.service';
import { GetOrderQuery } from './queries/get-order.query';

class PlaceOrderInput {
  @IsArray()
  @ArrayMinSize(1)
  @ArrayMaxSize(50)
  @IsInt({ each: true })
  @Min(1, { each: true })
  productIds!: number[];
}

class ReceiptQuery {
  /** A file extension; `order-receipt.<format>` has to be a template. */
  @IsOptional()
  @Matches(/^[a-z]{2,5}$/)
  format?: string;
}

@ApiTags('orders')
@Controller('orders')
@UseGuards(AbilityGuard)
export class OrdersController {
  constructor(
    private readonly orders: OrdersService,
    private readonly commands: CommandBus,
    private readonly queries: QueryBus,
    private readonly authorization: AuthorizationService,
    private readonly currentUser: CurrentUserResolver,
    private readonly views: ViewService,
  ) {}

  @Get()
  @ApiOperation({ summary: 'List orders' })
  findAll(@Query('userId') userId?: string): Promise<Order[]> {
    return this.orders.findAll(
      userId === undefined ? undefined : Number(userId),
    );
  }

  @Get('lines')
  @ApiOperation({
    summary: 'Every order line, a product read per line: an N+1 on purpose',
  })
  lines(): Promise<{ orderId: number; product: string | null }[]> {
    return this.orders.lines();
  }

  @Get(':id')
  @ApiOperation({ summary: 'An order with its items' })
  findOne(@Param('id', ParseIntPipe) id: number): Promise<Order> {
    return this.queries.execute(new GetOrderQuery(id));
  }

  @Post()
  @ApiOperation({ summary: 'Place an order, for the x-user-id user if sent' })
  async place(
    @Body() body: PlaceOrderInput,
    @Req() request: Request,
  ): Promise<Order> {
    const user = await this.currentUser.fromRequest(request);
    return this.commands.execute(
      new PlaceOrderCommand(body.productIds, user?.id ?? null),
    );
  }

  @Post(':id/ship')
  @RequireAbility({ gate: 'OrderPolicy', action: 'ship', subject: 'Order' })
  @ApiOperation({ summary: 'Ship a pending order; admins only (x-user-id)' })
  ship(@Param('id', ParseIntPipe) id: number): Promise<Order> {
    return this.commands.execute(new ShipOrderCommand(id));
  }

  @Post(':id/cancel')
  @ApiOperation({
    summary: 'Cancel a pending order; its owner or an admin (x-user-id)',
  })
  async cancel(
    @Param('id', ParseIntPipe) id: number,
    @Req() request: Request,
  ): Promise<Order> {
    const [order, user] = await Promise.all([
      this.orders.findOne(id),
      this.currentUser.fromRequest(request),
    ]);
    if (!this.authorization.can('OrderPolicy', 'cancel', order, user)) {
      throw new ForbiddenException('Only its owner or an admin may cancel it');
    }
    return this.commands.execute(new CancelOrderCommand(id));
  }

  @Get(':id/receipt')
  @Header('Cache-Control', 'no-store')
  @ApiOperation({
    summary: 'A receipt rendered by Handlebars: html or xml, 404 otherwise',
  })
  async receipt(
    @Param('id', ParseIntPipe) id: number,
    @Query() query: ReceiptQuery,
    @Res() response: Response,
  ): Promise<void> {
    const format = query.format ?? 'html';
    const order = await this.orders.findOne(id);
    const body = await this.views.render(`order-receipt.${format}`, {
      order,
      lines: order.items.map((item) => ({
        name: item.product?.name ?? `#${item.productId}`,
        quantity: item.quantity,
        price: (item.product?.price ?? 0).toFixed(2),
      })),
      total: order.total.toFixed(2),
    });

    response.type(format).send(body);
  }
}
