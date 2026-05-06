import { Module } from '@nestjs/common';
import { ConfigModule, ConfigService } from '@nestjs/config';

/**
 * Queue module for async retry handling via Bull + Redis.
 *
 * PRODUCTION SETUP:
 * Uncomment the BullModule imports after installing Redis and configuring REDIS_HOST/REDIS_PORT.
 *
 * ```typescript
 * import { BullModule } from '@nestjs/bull';
 * BullModule.forRootAsync({
 *   imports: [ConfigModule],
 *   useFactory: (config: ConfigService) => ({
 *     redis: {
 *       host: config.get('redis.host'),
 *       port: config.get('redis.port'),
 *     },
 *   }),
 *   inject: [ConfigService],
 * }),
 * BullModule.registerQueue({ name: 'payment-retry' }),
 * ```
 *
 * Then create a PaymentRetryProcessor:
 *
 * ```typescript
 * @Processor('payment-retry')
 * export class PaymentRetryProcessor {
 *   @Process('retry')
 *   async handleRetry(job: Job<{ paymentId: string }>) {
 *     return this.paymentsService.processPayment(job.data.paymentId);
 *   }
 * }
 * ```
 *
 * Benefits of queue-based retry:
 * - Survives server restarts (persisted in Redis)
 * - Distributed processing across multiple instances
 * - Visibility into pending / failed jobs via Bull Board
 * - Decouples retry scheduling from HTTP request lifecycle
 */
@Module({
  imports: [],
  providers: [],
  exports: [],
})
export class QueueModule {}
