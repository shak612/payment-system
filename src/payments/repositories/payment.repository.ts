import { Injectable, Logger } from '@nestjs/common';
import { Payment, PaymentStatus } from '../entities/payment.entity';
import { PaymentQueryDto } from '../dto/payment.dto';

/**
 * In-memory payment repository.
 * In production, replace with TypeORM/Prisma + PostgreSQL.
 * All mutation methods return clones to prevent external mutation.
 */
@Injectable()
export class PaymentRepository {
  private readonly logger = new Logger(PaymentRepository.name);
  private readonly store = new Map<string, Payment>();
  private readonly idempotencyIndex = new Map<string, string>(); // idempotencyKey -> paymentId

  async save(payment: Payment): Promise<Payment> {
    const clone = this.clone(payment);
    this.store.set(clone.id, clone);
    this.idempotencyIndex.set(clone.idempotencyKey, clone.id);
    return this.clone(clone);
  }

  async findById(id: string): Promise<Payment | null> {
    const payment = this.store.get(id);
    return payment ? this.clone(payment) : null;
  }

  async findByIdempotencyKey(key: string): Promise<Payment | null> {
    const paymentId = this.idempotencyIndex.get(key);
    if (!paymentId) return null;
    return this.findById(paymentId);
  }

  async findAll(query: PaymentQueryDto): Promise<{ data: Payment[]; total: number }> {
    let payments = Array.from(this.store.values());

    if (query.status) {
      payments = payments.filter((p) => p.status === query.status);
    }
    if (query.merchantId) {
      payments = payments.filter((p) => p.merchantId === query.merchantId);
    }
    if (query.customerId) {
      payments = payments.filter((p) => p.customerId === query.customerId);
    }

    // Sort by createdAt descending
    payments.sort((a, b) => b.createdAt.getTime() - a.createdAt.getTime());

    const total = payments.length;
    const page = query.page || 1;
    const limit = query.limit || 20;
    const offset = (page - 1) * limit;

    return {
      data: payments.slice(offset, offset + limit).map((p) => this.clone(p)),
      total,
    };
  }

  /**
   * Atomic compare-and-swap on status — only updates if current status matches expected.
   * Simulates optimistic locking / SELECT FOR UPDATE.
   */
  async compareAndSwapStatus(
    id: string,
    expectedStatus: PaymentStatus,
    newStatus: PaymentStatus,
    updates: Partial<Payment> = {},
  ): Promise<{ success: boolean; payment: Payment | null }> {
    const payment = this.store.get(id);
    if (!payment) return { success: false, payment: null };

    if (payment.status !== expectedStatus) {
      this.logger.warn(
        `CAS failed for ${id}: expected ${expectedStatus}, got ${payment.status}`,
      );
      return { success: false, payment: this.clone(payment) };
    }

    const updated: Payment = {
      ...payment,
      ...updates,
      status: newStatus,
      updatedAt: new Date(),
    };

    this.store.set(id, updated);
    return { success: true, payment: this.clone(updated) };
  }

  /**
   * Acquire a lock on a payment for exclusive processing.
   * Returns the lock token if acquired, null if already locked.
   */
  async acquireLock(id: string, lockToken: string, ttlMs: number): Promise<boolean> {
    const payment = this.store.get(id);
    if (!payment) return false;

    const now = new Date();

    // Check if there's an existing unexpired lock
    if (payment.lockToken && payment.lockedAt) {
      const lockAge = now.getTime() - payment.lockedAt.getTime();
      if (lockAge < ttlMs) {
        this.logger.warn(`Lock acquisition failed for payment ${id} — already locked`);
        return false;
      }
      // Lock expired — steal it
      this.logger.warn(`Stealing expired lock for payment ${id}`);
    }

    payment.lockToken = lockToken;
    payment.lockedAt = now;
    payment.updatedAt = now;
    this.store.set(id, payment);
    return true;
  }

  /**
   * Release a lock on a payment. Only the lock owner can release it.
   */
  async releaseLock(id: string, lockToken: string): Promise<boolean> {
    const payment = this.store.get(id);
    if (!payment) return false;

    if (payment.lockToken !== lockToken) {
      this.logger.warn(`Lock release failed for payment ${id} — wrong token`);
      return false;
    }

    payment.lockToken = undefined;
    payment.lockedAt = undefined;
    payment.updatedAt = new Date();
    this.store.set(id, payment);
    return true;
  }

  async count(): Promise<number> {
    return this.store.size;
  }

  async countByStatus(status: PaymentStatus): Promise<number> {
    return Array.from(this.store.values()).filter((p) => p.status === status).length;
  }

  private clone(payment: Payment): Payment {
    return JSON.parse(JSON.stringify(payment), (key, value) => {
      if (
        typeof value === 'string' &&
        /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}/.test(value)
      ) {
        return new Date(value);
      }
      return value;
    });
  }
}
