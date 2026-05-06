# Payment Processing System — System Design & Architecture

## Table of Contents
1. [Overview](#overview)
2. [System Architecture](#system-architecture)
3. [Payment Lifecycle](#payment-lifecycle)
4. [Key Design Decisions](#key-design-decisions)
5. [Resilience Patterns](#resilience-patterns)
6. [Concurrency & Idempotency](#concurrency--idempotency)
7. [Data Model](#data-model)
8. [API Reference](#api-reference)
9. [Scaling Considerations](#scaling-considerations)
10. [Production Checklist](#production-checklist)

---

## Overview

This system simulates a production-grade payment processing gateway. It handles the full payment lifecycle — from initiation through processing to final state — with robust handling of distributed systems challenges: network failures, timeouts, duplicate requests, concurrent processing, and partial failures.

### Core Capabilities

| Capability | Implementation |
|---|---|
| Payment Lifecycle | PENDING → PROCESSING → SUCCESS / FAILED |
| Idempotency | Per-request key with TTL, stored in Redis in production |
| Retry Logic | Exponential backoff with jitter, configurable max attempts |
| Concurrency Control | Pessimistic lock with TTL + Compare-and-Swap on status |
| Circuit Breaker | Closes after N consecutive failures, half-opens after timeout |
| Webhook Handling | Deduplication by transactionId, conflict-safe state updates |
| Rate Limiting | Per-IP throttling via @nestjs/throttler |
| Observability | Structured Winston logging on every lifecycle event |

---

## System Architecture

```
┌─────────────────────────────────────────────────────────────────┐
│                        Client / Merchant                        │
└────────────────────────────┬────────────────────────────────────┘
                             │ HTTPS
                             ▼
┌─────────────────────────────────────────────────────────────────┐
│                     NestJS API (Port 3000)                      │
│                                                                 │
│  ┌─────────────────┐  ┌──────────────────┐  ┌───────────────┐  │
│  │  PaymentsController│  │WebhookController │  │HealthController│ │
│  └────────┬────────┘  └────────┬─────────┘  └───────────────┘  │
│           │                    │                                 │
│  ┌────────▼────────────────────▼──────────┐                     │
│  │           PaymentsService               │                     │
│  │  • createPayment (idempotency check)   │                     │
│  │  • processPayment (lock + retry loop)  │                     │
│  │  • retryPayment (state reset + process)│                     │
│  │  • handleGatewayCallback (webhook)     │                     │
│  └─────┬──────────┬──────────────────────┘                     │
│        │          │                                              │
│  ┌─────▼──┐  ┌────▼────────────────┐                           │
│  │ Idempot│  │  RetryStrategyService│                           │
│  │encyServ│  │  (exponential backoff│                           │
│  │   ice  │  │   + jitter + guards) │                           │
│  └────────┘  └─────────────────────┘                           │
│        │                                                         │
│  ┌─────▼───────────┐   ┌───────────────────┐                   │
│  │PaymentRepository│   │   GatewayService   │                   │
│  │ (Map + CAS +    │   │ (simulate provider │                   │
│  │  Pessimistic    │   │  + circuit breaker)│                   │
│  │  Lock)          │   └───────────────────┘                   │
│  └─────────────────┘                                            │
└─────────────────────────────────────────────────────────────────┘

PRODUCTION ADDITIONS (dashed):
- - - - - - - - - - - - - - - - - - -
  ┌──────────────┐    ┌─────────────┐
  │  PostgreSQL  │    │    Redis    │ ← Idempotency + Queue
  │  (payments   │    │  (locks +   │
  │   table)     │    │   Bull jobs)│
  └──────────────┘    └─────────────┘
```

---

## Payment Lifecycle

### State Machine

```
                   ┌─────────┐
          Create   │         │
   ──────────────► │ PENDING │
                   │         │
                   └────┬────┘
                        │ process()
                        ▼
                   ┌─────────────┐
                   │             │
                   │ PROCESSING  │ ◄── Lock acquired here
                   │             │
                   └──────┬──────┘
                    /     │     \
           success /      │      \ failure
                  /       │       \
                 ▼        │        ▼
           ┌─────────┐    │   ┌──────────┐
           │         │    │   │          │
           │ SUCCESS │    │   │  FAILED  │ ─── if retries remain ───► PENDING
           │         │    │   │          │
           └─────────┘    │   └──────────┘
                          │        │
                          │        └── if maxRetries exhausted: terminal
```

### Transition Guards

| From | To | Condition |
|---|---|---|
| PENDING | PROCESSING | Lock acquired + CAS succeeds |
| PROCESSING | SUCCESS | Gateway returns success |
| PROCESSING | PENDING | Gateway fails + retries remaining |
| PROCESSING | FAILED | Gateway fails + no retries |
| FAILED | PENDING | Manual retry requested + retries remaining |

---

## Key Design Decisions

### 1. Compare-and-Swap (Optimistic Locking)

All status transitions use CAS: "only update if current status equals expected."
This prevents race conditions where two requests both think a payment is PENDING.

```typescript
async compareAndSwapStatus(id, expectedStatus, newStatus, updates)
// Returns { success: false } if status changed between read and write
```

**In production:** Implemented as `UPDATE payments SET status=$1 WHERE id=$2 AND status=$3 RETURNING *` — a single atomic SQL statement.

### 2. Pessimistic Lock (Concurrency Control)

Before processing, we acquire a time-bounded lock on the payment record.
This prevents two workers from processing the same payment simultaneously.

```
Worker A: acquireLock('pay_001', 'token_A', 30s) → true
Worker B: acquireLock('pay_001', 'token_B', 30s) → false (already locked)
```

Lock TTL ensures stale locks from crashed workers are auto-released.

**In production:** Use `SET pay_lock:pay_001 token_A NX EX 30` in Redis.

### 3. Exponential Backoff with Jitter

```
Delay = min(baseDelay × 2^(attempt-1) + jitter, maxDelay)

Attempt 1: 1000ms + jitter
Attempt 2: 2000ms + jitter
Attempt 3: 4000ms + jitter
...capped at maxDelay (30s)
```

**Why jitter?** Without it, multiple failed payments retry simultaneously, creating a "thundering herd" that overloads the gateway exactly when it's already struggling.

### 4. Idempotency Keys

Every payment creation must include an `x-idempotency-key` header.

```
POST /payments
x-idempotency-key: 550e8400-e29b-41d4-a716-446655440000

→ Creates new payment (pay_abc) and maps key → pay_abc

POST /payments (same key, network retry)
x-idempotency-key: 550e8400-e29b-41d4-a716-446655440000

→ Returns pay_abc unchanged (no duplicate created)
```

**In production:** `SET idem:550e8400... pay_abc NX EX 86400` in Redis.

### 5. Circuit Breaker

```
CLOSED (normal) ──[N consecutive failures]──► OPEN (rejecting)
                                                      │
                                               [timeout elapsed]
                                                      │
                                                      ▼
                                               HALF_OPEN (probe)
                                              /              \
                                     [success]                [failure]
                                         │                       │
                                         ▼                       ▼
                                      CLOSED                   OPEN
```

Prevents cascading failures: if the gateway is down, we stop hammering it and fail fast.

---

## Resilience Patterns

### Patterns Implemented

| Pattern | Where | Purpose |
|---|---|---|
| Circuit Breaker | GatewayService | Fail fast when gateway is degraded |
| Retry + Backoff | PaymentsService | Recover from transient failures |
| Idempotency | IdempotencyService | Safe request replay |
| CAS / Optimistic Lock | PaymentRepository | Concurrent state update safety |
| Pessimistic Lock | PaymentRepository | Prevent parallel processing |
| Timeout | GatewayService | Bound gateway call duration |
| Webhook Deduplication | WebhookDeduplicationService | Ignore duplicate callbacks |
| Rate Limiting | ThrottlerModule | Protect from abuse / DDoS |

### Bonus Patterns (Production)

| Pattern | Library | Notes |
|---|---|---|
| Queue-based retry | Bull + Redis | Survives restarts; distributed |
| Distributed lock | Redis SET NX | Replace in-memory lock |
| Dead Letter Queue | Bull DLQ | Inspect permanently failed jobs |
| Saga / Outbox | Debezium + Kafka | Reliable event publishing |

---

## Concurrency & Idempotency

### Scenario: Concurrent Process Requests

```
Request A: GET pay_001 → PENDING ──────► acquireLock(pay_001) → true
Request B: GET pay_001 → PENDING ──► acquireLock(pay_001) → false → ConflictException 409
```

Only one request proceeds. The other gets a 409 Conflict and should retry after a delay.

### Scenario: Duplicate Webhook

```
Gateway sends: { paymentId: pay_001, txn: txn_abc, success: true }
System processes, marks SUCCESS

Gateway resends (network retry): { paymentId: pay_001, txn: txn_abc, success: true }
System detects txn_abc already processed → IGNORES
```

### Scenario: Webhook Before Processing Completes

```
Payment state: PROCESSING (being processed by worker)
Gateway sends early callback: { success: true }
System: CAS(PROCESSING → SUCCESS) — correct, atomic
```

---

## Data Model

```sql
-- Production schema
CREATE TABLE payments (
  id               VARCHAR(32) PRIMARY KEY,
  idempotency_key  VARCHAR(255) UNIQUE NOT NULL,
  amount           INTEGER NOT NULL CHECK (amount > 0),
  currency         VARCHAR(3) NOT NULL,
  status           payment_status NOT NULL DEFAULT 'PENDING',
  merchant_id      VARCHAR(64) NOT NULL,
  customer_id      VARCHAR(64) NOT NULL,
  description      VARCHAR(255),
  metadata         JSONB,
  retry_count      INTEGER NOT NULL DEFAULT 0,
  max_retries      INTEGER NOT NULL DEFAULT 3,
  gateway_txn_id   VARCHAR(255),
  gateway_response JSONB,
  attempts         JSONB NOT NULL DEFAULT '[]',
  lock_token       VARCHAR(36),
  locked_at        TIMESTAMPTZ,
  created_at       TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  updated_at       TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  processed_at     TIMESTAMPTZ,
  failed_at        TIMESTAMPTZ
);

CREATE TYPE payment_status AS ENUM ('PENDING', 'PROCESSING', 'SUCCESS', 'FAILED');
CREATE INDEX idx_payments_status ON payments(status);
CREATE INDEX idx_payments_merchant ON payments(merchant_id);
CREATE INDEX idx_payments_idempotency ON payments(idempotency_key);
```

---

## API Reference

### Create Payment
```
POST /api/v1/payments
x-idempotency-key: <uuid>
Content-Type: application/json

{
  "amount": 1000,
  "currency": "USD",
  "merchantId": "merchant_123",
  "customerId": "customer_456",
  "description": "Order #12345",
  "metadata": { "orderId": "ORD-001" }
}

Response 201:
{
  "id": "pay_abc123456789",
  "status": "PENDING",
  "amount": 1000,
  ...
}
```

### Process Payment
```
POST /api/v1/payments/:id/process

Response 200:
{
  "id": "pay_abc123456789",
  "status": "SUCCESS",
  "gatewayTransactionId": "txn_xyz789",
  "retryCount": 2,
  "attempts": [...]
}
```

### Retry Failed Payment
```
POST /api/v1/payments/:id/retry
```

### Get Payment
```
GET /api/v1/payments/:id
```

### List Payments
```
GET /api/v1/payments?status=FAILED&merchantId=m_123&page=1&limit=20
```

### Gateway Webhook
```
POST /api/v1/webhooks/gateway
{
  "paymentId": "pay_abc",
  "transactionId": "txn_xyz",
  "success": true,
  "raw": { ... }
}
```

### Health Check
```
GET /api/v1/health
{
  "status": "ok",
  "gateway": {
    "state": "CLOSED",
    "consecutiveFailures": 0
  }
}
```

### API Docs (Swagger UI)
```
http://localhost:3000/api/docs
```

---

## Scaling Considerations

### Current (Single Instance — In-Memory)
- Repository: in-memory Map (no persistence, no shared state)
- Idempotency: in-memory TTL store
- Locks: in-memory per-process
- Retries: in-process retry loop

### Production (Multi-Instance — Distributed)

| Component | Current | Production |
|---|---|---|
| Storage | In-memory Map | PostgreSQL with row-level locking |
| Idempotency | In-memory Map | Redis SET NX EX |
| Locks | In-memory | Redis SET NX EX (Redlock pattern) |
| Retry Queue | In-process | Bull + Redis (persistent, distributed) |
| Logging | Console (Winston) | Winston → Datadog / CloudWatch |
| Metrics | None | Prometheus + Grafana |
| Tracing | None | OpenTelemetry + Jaeger |

### Horizontal Scaling Path

```
Load Balancer
     │
     ├── API Instance 1  ──┐
     ├── API Instance 2  ──┼──► PostgreSQL (primary + replicas)
     └── API Instance N  ──┘         │
                                      ▼
                               Redis Cluster
                             (locks + idempotency
                              + Bull queues)
```

### Throughput Estimates

| Scenario | RPS | Notes |
|---|---|---|
| Single instance | ~500 | Bottleneck: gateway latency |
| 10 instances + Redis | ~5,000 | Linear scale |
| Queue-based workers | ~50,000 | Decoupled from HTTP |

---

## Production Checklist

### Security
- [ ] API authentication (JWT / API keys)
- [ ] Webhook signature verification (HMAC-SHA256)
- [ ] TLS everywhere
- [ ] Input sanitization (done via class-validator)
- [ ] Rate limiting per merchant, not just per IP

### Reliability
- [ ] PostgreSQL with connection pooling (pgBouncer)
- [ ] Redis Sentinel / Cluster for HA
- [ ] Bull queue with dead-letter queue
- [ ] Health checks for K8s liveness/readiness probes
- [ ] Graceful shutdown (drain in-flight payments)

### Observability
- [ ] Structured JSON logs (done) → ship to ELK / Datadog
- [ ] Metrics: payment success rate, retry rate, gateway latency p99
- [ ] Distributed tracing (OpenTelemetry)
- [ ] Alerts: circuit breaker open, error rate spike, queue depth

### Testing
- [ ] Unit tests (done ✅)
- [ ] Integration tests (payment flow end-to-end)
- [ ] Load tests (k6 / Locust)
- [ ] Chaos engineering (kill gateway mid-processing)

---

*Document version: 1.0 | System: Payment Processing System | Stack: NestJS + TypeScript*
