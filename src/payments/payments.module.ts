import { Module } from '@nestjs/common';
import { PaymentsController } from './payments.controller';
import { PaymentsService } from './services/payments.service';
import { PaymentRepository } from './repositories/payment.repository';
import { IdempotencyService } from './services/idempotency.service';
import { RetryStrategyService } from './services/retry-strategy.service';
import { GatewayModule } from '../gateway/gateway.module';

@Module({
  imports: [GatewayModule],
  controllers: [PaymentsController],
  providers: [
    PaymentsService,
    PaymentRepository,
    IdempotencyService,
    RetryStrategyService,
  ],
  exports: [PaymentsService],
})
export class PaymentsModule {}
