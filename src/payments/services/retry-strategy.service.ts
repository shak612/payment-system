import { Injectable, Logger } from '@nestjs/common';
import { ConfigService } from '@nestjs/config';

export interface RetryConfig {
  maxAttempts: number;
  baseDelayMs: number;
  maxDelayMs: number;
  jitter: boolean;
}

export interface RetryContext {
  attempt: number;
  lastError?: Error;
  paymentId: string;
}

/**
 * Retry strategy implementing exponential backoff with optional jitter.
 *
 * Delay formula: min(baseDelay * 2^(attempt-1) + jitter, maxDelay)
 * This prevents the "thundering herd" problem when many requests retry simultaneously.
 */
@Injectable()
export class RetryStrategyService {
  private readonly logger = new Logger(RetryStrategyService.name);

  private readonly defaultConfig: RetryConfig;

  constructor(private readonly config: ConfigService) {
    this.defaultConfig = {
      maxAttempts: this.config.get('payment.maxRetryAttempts', 3),
      baseDelayMs: this.config.get('payment.retryBaseDelayMs', 1000),
      maxDelayMs: this.config.get('payment.retryMaxDelayMs', 30000),
      jitter: true,
    };
  }

  /**
   * Calculate delay before the next retry attempt.
   */
  calculateDelay(attempt: number, cfg?: Partial<RetryConfig>): number {
    const { baseDelayMs, maxDelayMs, jitter } = { ...this.defaultConfig, ...cfg };

    // Exponential backoff: base * 2^(attempt-1)
    const exponentialDelay = baseDelayMs * Math.pow(2, attempt - 1);

    // Add jitter (±25%) to spread out retry storms
    const jitterAmount = jitter ? exponentialDelay * 0.25 * (Math.random() * 2 - 1) : 0;

    const delay = Math.min(exponentialDelay + jitterAmount, maxDelayMs);

    this.logger.debug(
      `Retry delay for attempt ${attempt}: ${Math.round(delay)}ms ` +
        `(base=${baseDelayMs}ms, exponential=${exponentialDelay}ms, jitter=${Math.round(jitterAmount)}ms)`,
    );

    return Math.max(0, delay);
  }

  /**
   * Determine if a failed payment should be retried.
   */
  shouldRetry(retryCount: number, maxRetries: number, error?: Error): boolean {
    if (retryCount >= maxRetries) {
      this.logger.warn(`Max retries (${maxRetries}) exhausted`);
      return false;
    }

    // Non-retriable errors (e.g., invalid card, insufficient funds logic)
    if (error && this.isNonRetriableError(error)) {
      this.logger.warn(`Non-retriable error encountered: ${error.message}`);
      return false;
    }

    return true;
  }

  /**
   * Certain errors should not be retried (they won't resolve on their own).
   */
  private isNonRetriableError(error: Error): boolean {
    const nonRetriableMessages = [
      'INVALID_CARD',
      'CARD_EXPIRED',
      'INVALID_CVV',
      'BLOCKED_CARD',
      'FRAUD_DETECTED',
    ];
    return nonRetriableMessages.some((msg) => error.message.includes(msg));
  }

  /**
   * Sleep for the calculated delay.
   */
  async wait(attempt: number, cfg?: Partial<RetryConfig>): Promise<void> {
    const delay = this.calculateDelay(attempt, cfg);
    return new Promise((resolve) => setTimeout(resolve, delay));
  }

  getDefaultConfig(): RetryConfig {
    return { ...this.defaultConfig };
  }
}
