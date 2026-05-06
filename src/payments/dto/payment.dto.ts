import {
  IsString,
  IsNumber,
  IsEnum,
  IsOptional,
  IsObject,
  Min,
  Max,
  IsNotEmpty,
  Length,
  Matches,
} from 'class-validator';
import { ApiProperty, ApiPropertyOptional } from '@nestjs/swagger';
import { PaymentCurrency, PaymentStatus } from '../entities/payment.entity';

export class CreatePaymentDto {
  @ApiProperty({
    description: 'Payment amount in smallest currency unit (e.g. cents)',
    example: 1000,
    minimum: 1,
    maximum: 10000000,
  })
  @IsNumber()
  @Min(1, { message: 'Amount must be at least 1' })
  @Max(10000000, { message: 'Amount exceeds maximum limit' })
  amount: number;

  @ApiProperty({ enum: PaymentCurrency, example: PaymentCurrency.USD })
  @IsEnum(PaymentCurrency)
  currency: PaymentCurrency;

  @ApiProperty({ example: 'merchant_123', description: 'Merchant identifier' })
  @IsString()
  @IsNotEmpty()
  @Length(3, 64)
  merchantId: string;

  @ApiProperty({ example: 'customer_456', description: 'Customer identifier' })
  @IsString()
  @IsNotEmpty()
  @Length(3, 64)
  customerId: string;

  @ApiPropertyOptional({ example: 'Order #12345' })
  @IsOptional()
  @IsString()
  @Length(0, 255)
  description?: string;

  @ApiPropertyOptional({
    example: { orderId: 'ORD-001', productId: 'PROD-789' },
    description: 'Arbitrary metadata attached to the payment',
  })
  @IsOptional()
  @IsObject()
  metadata?: Record<string, unknown>;
}

export class RetryPaymentDto {
  @ApiPropertyOptional({
    description: 'Override the max retry count for this payment',
    minimum: 1,
    maximum: 10,
  })
  @IsOptional()
  @IsNumber()
  @Min(1)
  @Max(10)
  maxRetries?: number;
}

export class PaymentResponseDto {
  @ApiProperty({ example: 'pay_abc123' })
  id: string;

  @ApiProperty({ example: 'idem_key_xyz' })
  idempotencyKey: string;

  @ApiProperty({ example: 1000 })
  amount: number;

  @ApiProperty({ enum: PaymentCurrency })
  currency: PaymentCurrency;

  @ApiProperty({ enum: PaymentStatus })
  status: PaymentStatus;

  @ApiProperty({ example: 'merchant_123' })
  merchantId: string;

  @ApiProperty({ example: 'customer_456' })
  customerId: string;

  @ApiPropertyOptional()
  description?: string;

  @ApiProperty({ example: 0 })
  retryCount: number;

  @ApiProperty({ example: 3 })
  maxRetries: number;

  @ApiPropertyOptional()
  gatewayTransactionId?: string;

  @ApiProperty({ type: 'array', items: { type: 'object' } })
  attempts: unknown[];

  @ApiProperty()
  createdAt: Date;

  @ApiProperty()
  updatedAt: Date;

  @ApiPropertyOptional()
  processedAt?: Date;
}

export class PaymentListResponseDto {
  @ApiProperty({ type: [PaymentResponseDto] })
  data: PaymentResponseDto[];

  @ApiProperty({ example: 42 })
  total: number;

  @ApiProperty({ example: 1 })
  page: number;

  @ApiProperty({ example: 20 })
  limit: number;
}

export class PaymentQueryDto {
  @ApiPropertyOptional({ enum: PaymentStatus })
  @IsOptional()
  @IsEnum(PaymentStatus)
  status?: PaymentStatus;

  @ApiPropertyOptional({ example: 'merchant_123' })
  @IsOptional()
  @IsString()
  merchantId?: string;

  @ApiPropertyOptional({ example: 'customer_456' })
  @IsOptional()
  @IsString()
  customerId?: string;

  @ApiPropertyOptional({ example: 1, default: 1 })
  @IsOptional()
  @IsNumber()
  @Min(1)
  page?: number = 1;

  @ApiPropertyOptional({ example: 20, default: 20 })
  @IsOptional()
  @IsNumber()
  @Min(1)
  @Max(100)
  limit?: number = 20;
}
