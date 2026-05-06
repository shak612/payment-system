import { Injectable, Logger } from '@nestjs/common';

interface IdempotencyRecord {
  paymentId: string;
  createdAt: Date;
  ttlMs: number;
}

/**
 * Idempotency service — ensures the same request (identified by idempotency key)
 * returns the same result regardless of how many times it's submitted.
 *
 * In production: back this with Redis (SET NX + EXPIRE) for distributed safety.
 */
@Injectable()
export class IdempotencyService {
  private readonly logger = new Logger(IdempotencyService.name);
  private readonly store = new Map<string, IdempotencyRecord>();

  /**
   * Register an idempotency key → payment ID mapping.
   * Returns false if the key was already registered (duplicate request).
   */
  register(key: string, paymentId: string, ttlSeconds = 86400): boolean {
    this.cleanup();

    if (this.store.has(key)) {
      this.logger.warn(`Duplicate idempotency key detected: ${key}`);
      return false;
    }

    this.store.set(key, {
      paymentId,
      createdAt: new Date(),
      ttlMs: ttlSeconds * 1000,
    });

    this.logger.debug(`Registered idempotency key ${key} → payment ${paymentId}`);
    return true;
  }

  /**
   * Look up a payment ID by idempotency key.
   * Returns null if not found or expired.
   */
  getPaymentId(key: string): string | null {
    const record = this.store.get(key);
    if (!record) return null;

    const age = Date.now() - record.createdAt.getTime();
    if (age > record.ttlMs) {
      this.store.delete(key);
      return null;
    }

    return record.paymentId;
  }

  exists(key: string): boolean {
    return this.getPaymentId(key) !== null;
  }

  /** Remove expired entries */
  private cleanup(): void {
    const now = Date.now();
    for (const [key, record] of this.store.entries()) {
      if (now - record.createdAt.getTime() > record.ttlMs) {
        this.store.delete(key);
      }
    }
  }

  get size(): number {
    return this.store.size;
  }
}
