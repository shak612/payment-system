import { NestFactory } from '@nestjs/core';
import { ValidationPipe, VersioningType } from '@nestjs/common';
import { DocumentBuilder, SwaggerModule } from '@nestjs/swagger';
import { AppModule } from './app.module';
import { WinstonModule } from 'nest-winston';
import { createLogger } from './common/logger/logger.factory';

async function bootstrap() {
  const logger = createLogger();

  const app = await NestFactory.create(AppModule, {
    logger: WinstonModule.createLogger({ instance: logger }),
  });

  // Global prefix & versioning
  app.setGlobalPrefix('api');
  app.enableVersioning({ type: VersioningType.URI, defaultVersion: '1' });

  // Global validation pipe
  app.useGlobalPipes(
    new ValidationPipe({
      whitelist: true,
      forbidNonWhitelisted: true,
      transform: true,
      transformOptions: { enableImplicitConversion: true },
    }),
  );

  // Swagger / OpenAPI documentation
  const config = new DocumentBuilder()
    .setTitle('Payment Processing System')
    .setDescription(
      `
## Overview
A production-grade payment processing system that simulates real-world payment gateway behavior.

## Features
- **Payment Lifecycle**: Initiate, process, and track payments (Pending → Processing → Success/Failed)
- **Idempotency**: Repeat-safe via idempotency keys — same request, same result
- **Retry Logic**: Exponential backoff with configurable max attempts
- **Concurrency Control**: Mutex locks prevent parallel processing of the same payment
- **Webhook Handling**: Async gateway callbacks with deduplication
- **Circuit Breaker**: Automatic failover when gateway is degraded
- **Rate Limiting**: Per-IP throttling on all endpoints

## Payment States
\`\`\`
PENDING → PROCESSING → SUCCESS
                     ↘ FAILED (retriable) → PENDING (retry)
                     ↘ FAILED (exhausted)
\`\`\`
      `,
    )
    .setVersion('1.0')
    .addTag('payments', 'Payment lifecycle operations')
    .addTag('webhooks', 'Gateway callback handling')
    .addTag('health', 'System health & circuit breaker status')
    .addApiKey({ type: 'apiKey', name: 'x-idempotency-key', in: 'header' }, 'idempotency-key')
    .build();

  const document = SwaggerModule.createDocument(app, config);
  SwaggerModule.setup('api/docs', app, document, {
    swaggerOptions: { persistAuthorization: true, tagsSorter: 'alpha' },
  });

  const port = process.env.PORT || 3000;
  await app.listen(port);

  logger.info(`🚀 Payment system running on http://localhost:${port}/api/v1`);
  logger.info(`📖 API docs at http://localhost:${port}/api/docs`);
}

bootstrap();
