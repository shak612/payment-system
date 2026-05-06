import { Module } from '@nestjs/common';
import { WebhookController } from './webhook.controller';
import { WebhookDeduplicationService } from './webhook-dedup.service';
import { PaymentsModule } from '../payments/payments.module';

@Module({
  imports: [PaymentsModule],
  controllers: [WebhookController],
  providers: [WebhookDeduplicationService],
})
export class WebhookModule {}
