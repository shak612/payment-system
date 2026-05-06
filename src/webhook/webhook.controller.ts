import {
  Controller,
  Post,
  Body,
  HttpCode,
  HttpStatus,
  Logger,
} from '@nestjs/common';
import { ApiTags, ApiOperation, ApiResponse, ApiBody } from '@nestjs/swagger';
import { IsString, IsBoolean, IsObject, IsOptional } from 'class-validator';
import { ApiProperty, ApiPropertyOptional } from '@nestjs/swagger';
import { PaymentsService } from '../payments/services/payments.service';
import { WebhookDeduplicationService } from './webhook-dedup.service';

export class WebhookPayloadDto {
  @ApiProperty({ example: 'pay_abc123' })
  @IsString()
  paymentId: string;

  @ApiProperty({ example: 'txn_xyz789' })
  @IsString()
  transactionId: string;

  @ApiProperty({ example: true })
  @IsBoolean()
  success: boolean;

  @ApiPropertyOptional({ example: { code: 'AUTHORIZED', message: 'Payment authorized' } })
  @IsOptional()
  @IsObject()
  raw?: Record<string, unknown>;
}

@ApiTags('webhooks')
@Controller('webhooks')
export class WebhookController {
  private readonly logger = new Logger(WebhookController.name);

  constructor(
    private readonly paymentsService: PaymentsService,
    private readonly dedup: WebhookDeduplicationService,
  ) {}

  @Post('gateway')
  @HttpCode(HttpStatus.OK)
  @ApiOperation({
    summary: 'Receive gateway callback',
    description: `
Endpoint for the payment gateway to notify us of async payment outcomes.

Handles:
- **Early callbacks**: Payment may still be PROCESSING — state is updated correctly
- **Duplicate callbacks**: Same transactionId is detected and ignored
- **Conflicting state**: Already-terminal payments are not re-updated
- **Out-of-order**: Handled via compare-and-swap on the current state
    `,
  })
  @ApiBody({ type: WebhookPayloadDto })
  @ApiResponse({ status: 200, description: 'Webhook received and processed' })
  @ApiResponse({ status: 200, description: 'Duplicate webhook ignored' })
  async handleGatewayWebhook(@Body() payload: WebhookPayloadDto): Promise<{ received: boolean; duplicate: boolean }> {
    this.logger.log(
      `Webhook received — payment: ${payload.paymentId}, txn: ${payload.transactionId}, success: ${payload.success}`,
    );

    // ── Deduplication check ──
    if (this.dedup.isDuplicate(payload.paymentId, payload.transactionId)) {
      this.logger.warn(
        `Duplicate webhook for payment ${payload.paymentId} / txn ${payload.transactionId} — ignoring`,
      );
      this.dedup.record(payload.paymentId, payload.transactionId, true);
      return { received: true, duplicate: true };
    }

    this.dedup.record(payload.paymentId, payload.transactionId, false);

    // Delegate to payments service for state update
    await this.paymentsService.handleGatewayCallback(
      payload.paymentId,
      payload.transactionId,
      payload.success,
      payload.raw || {},
    );

    return { received: true, duplicate: false };
  }
}
