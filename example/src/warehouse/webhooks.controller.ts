import { Body, Controller, HttpCode, Logger, Post } from '@nestjs/common';
import { ApiOperation, ApiTags } from '@nestjs/swagger';

/** Receives the order webhooks `NotificationService.sendWebhook` posts. */
@ApiTags('webhooks')
@Controller('webhooks')
export class WebhooksController {
  private readonly logger = new Logger(WebhooksController.name);

  @Post('order-events')
  @HttpCode(202)
  @ApiOperation({ summary: 'Receives an order event webhook' })
  receive(@Body() body: { event?: string; orderId?: number }): {
    accepted: true;
  } {
    this.logger.log(
      `Webhook received: ${body.event ?? 'unknown'} for order ${body.orderId ?? '?'}`,
    );
    return { accepted: true };
  }
}
