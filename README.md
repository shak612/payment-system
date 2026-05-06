# Payment Processing System

A production-grade payment processing system built with **NestJS + TypeScript** that simulates real-world payment gateway behavior with robust handling of distributed systems challenges.

## Features

| Feature | Implementation |
|---|---|
| **Payment Lifecycle** | PENDING → PROCESSING → SUCCESS / FAILED |
| **Idempotency** | `x-idempotency-key` header with TTL-based deduplication |
| **Retry Logic** | Exponential backoff with jitter, configurable max retries |
| **Concurrency Control** | Pessimistic lock + Compare-and-Swap on status transitions |
| **Circuit Breaker** | Auto-opens after N failures, half-opens after timeout |
| **Webhook Handling** | Duplicate detection, conflict-safe async state updates |
| **Rate Limiting** | Per-IP throttling (10 req/s, 100 req/min) |
| **API Documentation** | Full Swagger/OpenAPI at `/api/docs` |
| **Observability** | Structured Winston logging on every lifecycle event |

## Quick Start

```bash
# Install dependencies
npm install

# Copy environment config
cp .env.example .env

# Start development server
npm run start:dev

# Open API docs
open http://localhost:3000/api/docs
```

## Running Tests

```bash
# Run all tests
npm test

# With coverage
npm run test:cov

# Watch mode
npm run test:watch
```

## Project Structure

```
src/
├── main.ts                          # Bootstrap + Swagger setup
├── app.module.ts                    # Root module
├── payments/
│   ├── payments.controller.ts       # REST endpoints
│   ├── payments.module.ts
│   ├── dto/payment.dto.ts           # Request/response DTOs with validation
│   ├── entities/payment.entity.ts   # Payment type + enums
│   ├── repositories/
│   │   └── payment.repository.ts   # Data access (CAS + locks)
│   └── services/
│       ├── payments.service.ts      # Core orchestration + retry loop
│       ├── idempotency.service.ts   # Duplicate request detection
│       └── retry-strategy.service.ts# Exponential backoff
├── gateway/
│   └── gateway.service.ts          # External gateway sim + circuit breaker
├── webhook/
│   ├── webhook.controller.ts       # Async callback endpoint
│   └── webhook-dedup.service.ts    # Webhook deduplication
├── health/
│   └── health.module.ts            # Health check + circuit breaker reset
├── queue/
│   └── queue.module.ts             # Bull queue (documented, ready to enable)
└── common/
    ├── config/configuration.ts
    └── logger/logger.factory.ts
```

## API Endpoints

| Method | Path | Description |
|---|---|---|
| `POST` | `/api/v1/payments` | Create a payment (requires `x-idempotency-key`) |
| `POST` | `/api/v1/payments/:id/process` | Process a pending payment |
| `POST` | `/api/v1/payments/:id/retry` | Retry a failed payment |
| `GET` | `/api/v1/payments` | List payments (filterable + paginated) |
| `GET` | `/api/v1/payments/stats` | Payment counts by status |
| `GET` | `/api/v1/payments/:id` | Get single payment |
| `POST` | `/api/v1/webhooks/gateway` | Receive async gateway callback |
| `GET` | `/api/v1/health` | System health + circuit breaker state |
| `POST` | `/api/v1/health/circuit-breaker/reset` | Force-reset circuit breaker |

## Example Usage

```bash
# 1. Create a payment
curl -X POST http://localhost:3000/api/v1/payments \
  -H "Content-Type: application/json" \
  -H "x-idempotency-key: $(uuidgen)" \
  -d '{"amount": 1000, "currency": "USD", "merchantId": "m_001", "customerId": "c_001"}'

# 2. Process the payment
curl -X POST http://localhost:3000/api/v1/payments/pay_abc123/process

# 3. Check status
curl http://localhost:3000/api/v1/payments/pay_abc123

# 4. Simulate a webhook callback
curl -X POST http://localhost:3000/api/v1/webhooks/gateway \
  -H "Content-Type: application/json" \
  -d '{"paymentId": "pay_abc123", "transactionId": "txn_xyz", "success": true}'
```

## Configuration

| Variable | Default | Description |
|---|---|---|
| `MAX_RETRY_ATTEMPTS` | `3` | Max retry attempts per payment |
| `RETRY_BASE_DELAY_MS` | `1000` | Base delay for exponential backoff |
| `RETRY_MAX_DELAY_MS` | `30000` | Max retry delay cap |
| `GATEWAY_SUCCESS_RATE` | `0.7` | Simulated gateway success probability |
| `GATEWAY_TIMEOUT_MS` | `5000` | Gateway call hard timeout |
| `CIRCUIT_BREAKER_THRESHOLD` | `5` | Failures before circuit opens |
| `CIRCUIT_BREAKER_TIMEOUT_MS` | `30000` | How long circuit stays open |

## System Design

See [docs/SYSTEM_DESIGN.md](docs/SYSTEM_DESIGN.md) for full architecture, state machine diagrams, scaling strategy, and production checklist.
