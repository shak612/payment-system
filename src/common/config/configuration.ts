export default () => ({
  port: parseInt(process.env.PORT, 10) || 3000,
  payment: {
    maxRetryAttempts: parseInt(process.env.MAX_RETRY_ATTEMPTS, 10) || 3,
    retryBaseDelayMs: parseInt(process.env.RETRY_BASE_DELAY_MS, 10) || 1000,
    retryMaxDelayMs: parseInt(process.env.RETRY_MAX_DELAY_MS, 10) || 30000,
    timeoutMs: parseInt(process.env.PAYMENT_TIMEOUT_MS, 10) || 5000,
    idempotencyTtlSeconds: parseInt(process.env.IDEMPOTENCY_TTL_SECONDS, 10) || 86400,
  },
  gateway: {
    successRate: parseFloat(process.env.GATEWAY_SUCCESS_RATE) || 0.7,
    delayMinMs: parseInt(process.env.GATEWAY_DELAY_MIN_MS, 10) || 100,
    delayMaxMs: parseInt(process.env.GATEWAY_DELAY_MAX_MS, 10) || 2000,
    timeoutMs: parseInt(process.env.GATEWAY_TIMEOUT_MS, 10) || 5000,
  },
  circuitBreaker: {
    threshold: parseInt(process.env.CIRCUIT_BREAKER_THRESHOLD, 10) || 5,
    timeoutMs: parseInt(process.env.CIRCUIT_BREAKER_TIMEOUT_MS, 10) || 30000,
  },
  redis: {
    host: process.env.REDIS_HOST || 'localhost',
    port: parseInt(process.env.REDIS_PORT, 10) || 6379,
  },
  rateLimit: {
    ttl: parseInt(process.env.RATE_LIMIT_TTL, 10) || 60,
    max: parseInt(process.env.RATE_LIMIT_MAX, 10) || 100,
  },
});
