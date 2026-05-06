import { Injectable, Logger, ServiceUnavailableException } from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import { Payment } from '../payments/entities/payment.entity';

export interface GatewayResult {
  success: boolean;
  transactionId: string | null;
  error?: Error;
  raw: Record<string, unknown>;
  durationMs?: number;
}

enum CircuitState {
  CLOSED = 'CLOSED',     // Normal operation
  OPEN = 'OPEN',         // Failing — rejecting requests
  HALF_OPEN = 'HALF_OPEN', // Probing — allowing one request through
}

/**
 * External Gateway Service — simulates a real payment provider.
 *
 * Behaviors:
 *  - Random success/failure based on configured success rate
 *  - Random latency (min–max delay)
 *  - Occasional timeouts
 *  - Circuit breaker: opens after N consecutive failures, resets after timeout
 */
@Injectable()
export class GatewayService {
  private readonly logger = new Logger(GatewayService.name);

  // Config
  private readonly successRate: number;
  private readonly delayMin: number;
  private readonly delayMax: number;
  private readonly timeoutMs: number;
  private readonly cbThreshold: number;
  private readonly cbTimeoutMs: number;

  // Circuit breaker state
  private circuitState: CircuitState = CircuitState.CLOSED;
  private consecutiveFailures = 0;
  private circuitOpenedAt?: Date;

  constructor(private readonly config: ConfigService) {
    this.successRate = this.config.get('gateway.successRate', 0.7);
    this.delayMin = this.config.get('gateway.delayMinMs', 100);
    this.delayMax = this.config.get('gateway.delayMaxMs', 2000);
    this.timeoutMs = this.config.get('gateway.timeoutMs', 5000);
    this.cbThreshold = this.config.get('circuitBreaker.threshold', 5);
    this.cbTimeoutMs = this.config.get('circuitBreaker.timeoutMs', 30000);
  }

  /**
   * Charge a payment via the simulated external gateway.
   */
  async charge(payment: Payment): Promise<GatewayResult> {
    // ── Circuit breaker check ──
    this.evaluateCircuit();

    if (this.circuitState === CircuitState.OPEN) {
      this.logger.error(`Circuit OPEN — rejecting payment ${payment.id}`);
      throw new ServiceUnavailableException('Payment gateway circuit is open — too many failures');
    }

    const start = Date.now();

    try {
      const result = await this.executeWithTimeout(payment);

      if (result.success) {
        this.onSuccess();
      } else {
        this.onFailure();
      }

      result.durationMs = Date.now() - start;
      return result;

    } catch (err) {
      this.onFailure();
      return {
        success: false,
        transactionId: null,
        error: err as Error,
        raw: { error: (err as Error).message },
        durationMs: Date.now() - start,
      };
    }
  }

  /**
   * Execute a gateway call with a hard timeout.
   */
  private executeWithTimeout(payment: Payment): Promise<GatewayResult> {
    return Promise.race([
      this.simulateGatewayCall(payment),
      this.createTimeoutPromise(this.timeoutMs),
    ]);
  }

  private createTimeoutPromise(ms: number): Promise<never> {
    return new Promise((_, reject) =>
      setTimeout(() => reject(new Error(`GATEWAY_TIMEOUT: exceeded ${ms}ms`)), ms),
    );
  }

  /**
   * Simulate a real gateway with random delays, success/failure, and edge cases.
   */
  private async simulateGatewayCall(payment: Payment): Promise<GatewayResult> {
    // Random delay to simulate network latency
    const delay = this.delayMin + Math.random() * (this.delayMax - this.delayMin);
    await new Promise((r) => setTimeout(r, delay));

    // 5% chance of a non-retriable error
    if (Math.random() < 0.05) {
      const errors = ['INVALID_CARD', 'CARD_EXPIRED', 'BLOCKED_CARD'];
      const err = errors[Math.floor(Math.random() * errors.length)];
      this.logger.warn(`Gateway returned non-retriable error for ${payment.id}: ${err}`);
      return {
        success: false,
        transactionId: null,
        error: new Error(err),
        raw: { code: err, payment_id: payment.id },
      };
    }

    // Random success/failure based on configured rate
    const success = Math.random() < this.successRate;
    const transactionId = success ? `txn_${Date.now()}_${Math.random().toString(36).slice(2, 9)}` : null;

    this.logger.debug(
      `Gateway response for ${payment.id}: ${success ? 'SUCCESS' : 'FAILURE'} ` +
        `[txn: ${transactionId}, delay: ${Math.round(delay)}ms]`,
    );

    return {
      success,
      transactionId,
      error: success ? undefined : new Error('GATEWAY_DECLINED: Payment declined by issuer'),
      raw: {
        gateway: 'SimulatedGateway v1',
        transaction_id: transactionId,
        payment_id: payment.id,
        amount: payment.amount,
        currency: payment.currency,
        outcome: success ? 'authorized' : 'declined',
        latency_ms: Math.round(delay),
      },
    };
  }

  // ─────────────────── Circuit Breaker Logic ────────────────────

  private evaluateCircuit(): void {
    if (this.circuitState === CircuitState.OPEN && this.circuitOpenedAt) {
      const age = Date.now() - this.circuitOpenedAt.getTime();
      if (age > this.cbTimeoutMs) {
        this.logger.log('Circuit transitioning OPEN → HALF_OPEN (probe allowed)');
        this.circuitState = CircuitState.HALF_OPEN;
      }
    }
  }

  private onSuccess(): void {
    if (this.circuitState === CircuitState.HALF_OPEN) {
      this.logger.log('Circuit transitioning HALF_OPEN → CLOSED (probe succeeded)');
    }
    this.circuitState = CircuitState.CLOSED;
    this.consecutiveFailures = 0;
    this.circuitOpenedAt = undefined;
  }

  private onFailure(): void {
    this.consecutiveFailures++;
    this.logger.warn(`Gateway failure #${this.consecutiveFailures}`);

    if (this.consecutiveFailures >= this.cbThreshold && this.circuitState !== CircuitState.OPEN) {
      this.circuitState = CircuitState.OPEN;
      this.circuitOpenedAt = new Date();
      this.logger.error(
        `🔴 Circuit OPENED after ${this.consecutiveFailures} consecutive failures. ` +
          `Will probe again in ${this.cbTimeoutMs}ms`,
      );
    }
  }

  getCircuitStatus(): {
    state: CircuitState;
    consecutiveFailures: number;
    openedAt?: Date;
  } {
    return {
      state: this.circuitState,
      consecutiveFailures: this.consecutiveFailures,
      openedAt: this.circuitOpenedAt,
    };
  }

  /** Force-reset circuit (for testing / admin) */
  resetCircuit(): void {
    this.circuitState = CircuitState.CLOSED;
    this.consecutiveFailures = 0;
    this.circuitOpenedAt = undefined;
    this.logger.warn('Circuit breaker manually reset');
  }
}
