import {
  Injectable,
  Logger,
  NotFoundException,
  ConflictException,
  BadRequestException,
} from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import { v4 as uuidv4 } from 'uuid';
import { Payment, PaymentStatus } from '../entities/payment.entity';
import { CreatePaymentDto, PaymentQueryDto } from '../dto/payment.dto';
import { PaymentRepository } from '../repositories/payment.repository';
import { IdempotencyService } from './idempotency.service';
import { RetryStrategyService } from './retry-strategy.service';
import { GatewayService, GatewayResult } from '../../gateway/gateway.service';

@Injectable()
export class PaymentsService {
  private readonly logger = new Logger(PaymentsService.name);
  private readonly LOCK_TTL_MS = 30_000; // 30s lock TTL

  constructor(
    private readonly repository: PaymentRepository,
    private readonly idempotency: IdempotencyService,
    private readonly retryStrategy: RetryStrategyService,
    private readonly gateway: GatewayService,
    private readonly config: ConfigService,
  ) {}

  // ─────────────────────────── CREATE ───────────────────────────

  /**
   * Initiate a new payment.
   * Idempotency key (from header) ensures duplicate requests return the same payment.
   */
  async createPayment(
    dto: CreatePaymentDto,
    idempotencyKey: string,
  ): Promise<Payment> {
    this.logger.log(`Creating payment — idempotency key: ${idempotencyKey}`, {
      amount: dto.amount,
      currency: dto.currency,
      merchantId: dto.merchantId,
    });

    // ── Idempotency check ──
    const existingId = this.idempotency.getPaymentId(idempotencyKey);
    if (existingId) {
      this.logger.warn(`Returning existing payment for idempotency key ${idempotencyKey}`);
      const existing = await this.repository.findById(existingId);
      if (existing) return existing;
    }

    // ── Create payment record ──
    const payment: Payment = {
      id: `pay_${uuidv4().replace(/-/g, '').slice(0, 16)}`,
      idempotencyKey,
      amount: dto.amount,
      currency: dto.currency,
      merchantId: dto.merchantId,
      customerId: dto.customerId,
      description: dto.description,
      metadata: dto.metadata,
      status: PaymentStatus.PENDING,
      retryCount: 0,
      maxRetries: this.config.get('payment.maxRetryAttempts', 3),
      attempts: [],
      createdAt: new Date(),
      updatedAt: new Date(),
    };

    const saved = await this.repository.save(payment);

    // Register idempotency key AFTER save succeeds
    this.idempotency.register(
      idempotencyKey,
      saved.id,
      this.config.get('payment.idempotencyTtlSeconds', 86400),
    );

    this.logger.log(`Payment created: ${saved.id} [${saved.status}]`);
    return saved;
  }

  // ─────────────────────────── PROCESS ──────────────────────────

  /**
   * Process a payment through the external gateway.
   * Implements:
   *   - Concurrency lock (prevent parallel processing)
   *   - Status guards (only PENDING payments can be processed)
   *   - Automatic retry with exponential backoff on failure
   */
  async processPayment(id: string): Promise<Payment> {
    const payment = await this.repository.findById(id);
    if (!payment) throw new NotFoundException(`Payment ${id} not found`);

    if (payment.status === PaymentStatus.SUCCESS) {
      this.logger.warn(`Payment ${id} already succeeded — skipping`);
      return payment;
    }

    if (payment.status === PaymentStatus.PROCESSING) {
      throw new ConflictException(`Payment ${id} is already being processed`);
    }

    if (payment.status === PaymentStatus.FAILED && payment.retryCount >= payment.maxRetries) {
      throw new BadRequestException(
        `Payment ${id} has exhausted all ${payment.maxRetries} retry attempts`,
      );
    }

    return this.executeWithLock(id, () => this.runProcessingCycle(id));
  }

  /**
   * Retry a previously failed payment.
   */
  async retryPayment(id: string): Promise<Payment> {
    const payment = await this.repository.findById(id);
    if (!payment) throw new NotFoundException(`Payment ${id} not found`);

    if (payment.status === PaymentStatus.SUCCESS) {
      throw new BadRequestException(`Payment ${id} already succeeded — no retry needed`);
    }

    if (payment.status !== PaymentStatus.FAILED) {
      throw new BadRequestException(
        `Payment ${id} cannot be retried from status ${payment.status}`,
      );
    }

    if (payment.retryCount >= payment.maxRetries) {
      throw new BadRequestException(
        `Payment ${id} has exhausted ${payment.maxRetries} retry attempts`,
      );
    }

    this.logger.log(`Manual retry requested for payment ${id} (attempt ${payment.retryCount + 1})`);

    // Reset to PENDING for retry
    await this.repository.compareAndSwapStatus(
      id,
      PaymentStatus.FAILED,
      PaymentStatus.PENDING,
      { updatedAt: new Date() },
    );

    return this.processPayment(id);
  }

  // ─────────────────────────── READ ─────────────────────────────

  async findById(id: string): Promise<Payment> {
    const payment = await this.repository.findById(id);
    if (!payment) throw new NotFoundException(`Payment ${id} not found`);
    return payment;
  }

  async findAll(query: PaymentQueryDto): Promise<{ data: Payment[]; total: number; page: number; limit: number }> {
    const { data, total } = await this.repository.findAll(query);
    return { data, total, page: query.page || 1, limit: query.limit || 20 };
  }

  async getStats(): Promise<Record<string, number>> {
    const statuses = Object.values(PaymentStatus);
    const counts = await Promise.all(
      statuses.map(async (s) => [s, await this.repository.countByStatus(s)]),
    );
    return Object.fromEntries(counts);
  }

  // ─────────────────────────── INTERNAL ─────────────────────────

  /**
   * Acquire a distributed lock, execute fn, then release.
   * Prevents concurrent processing of the same payment.
   */
  private async executeWithLock<T>(id: string, fn: () => Promise<T>): Promise<T> {
    const lockToken = uuidv4();

    const acquired = await this.repository.acquireLock(id, lockToken, this.LOCK_TTL_MS);
    if (!acquired) {
      throw new ConflictException(`Payment ${id} is locked — concurrent processing detected`);
    }

    this.logger.debug(`Lock acquired for payment ${id} [token: ${lockToken.slice(0, 8)}...]`);

    try {
      return await fn();
    } finally {
      await this.repository.releaseLock(id, lockToken);
      this.logger.debug(`Lock released for payment ${id}`);
    }
  }

  /**
   * Core processing loop with retry logic.
   */
  private async runProcessingCycle(id: string): Promise<Payment> {
    let payment = await this.repository.findById(id);

    while (true) {
      // Transition to PROCESSING
      const { success, payment: lockedPayment } = await this.repository.compareAndSwapStatus(
        id,
        PaymentStatus.PENDING,
        PaymentStatus.PROCESSING,
        { updatedAt: new Date() },
      );

      if (!success) {
        this.logger.error(`Failed to transition payment ${id} to PROCESSING`);
        throw new ConflictException(`Concurrent state change detected for payment ${id}`);
      }

      payment = lockedPayment;
      const attemptNumber = payment.retryCount + 1;

      this.logger.log(`Processing payment ${id} — attempt ${attemptNumber}/${payment.maxRetries}`);

      const attemptStart = new Date();

      // ── Call external gateway ──
      let result: GatewayResult;
      try {
        result = await this.gateway.charge(payment);
      } catch (err) {
        result = { success: false, error: err as Error, transactionId: null, raw: {} };
      }

      const attemptEnd = new Date();

      // ── Record attempt ──
      const attempt = {
        attemptNumber,
        startedAt: attemptStart,
        completedAt: attemptEnd,
        status: result.success ? ('SUCCESS' as const) : ('FAILED' as const),
        gatewayTransactionId: result.transactionId,
        errorMessage: result.error?.message,
      };

      if (result.success) {
        // ── SUCCESS ──
        await this.repository.compareAndSwapStatus(
          id,
          PaymentStatus.PROCESSING,
          PaymentStatus.SUCCESS,
          {
            retryCount: payment.retryCount + 1,
            gatewayTransactionId: result.transactionId,
            gatewayResponse: result.raw,
            processedAt: new Date(),
            attempts: [...payment.attempts, attempt],
          },
        );

        const final = await this.repository.findById(id);
        this.logger.log(
          `✅ Payment ${id} succeeded [txn: ${result.transactionId}] after ${attemptNumber} attempt(s)`,
        );
        return final;

      } else {
        // ── FAILURE ──
        const nextRetryCount = payment.retryCount + 1;
        const canRetry = this.retryStrategy.shouldRetry(
          nextRetryCount,
          payment.maxRetries,
          result.error,
        );

        this.logger.warn(
          `Payment ${id} attempt ${attemptNumber} failed: ${result.error?.message}. ` +
            `canRetry=${canRetry}, retryCount=${nextRetryCount}/${payment.maxRetries}`,
        );

        if (!canRetry) {
          // Permanently FAILED
          await this.repository.compareAndSwapStatus(
            id,
            PaymentStatus.PROCESSING,
            PaymentStatus.FAILED,
            {
              retryCount: nextRetryCount,
              failedAt: new Date(),
              gatewayResponse: result.raw,
              attempts: [...payment.attempts, attempt],
            },
          );

          const final = await this.repository.findById(id);
          this.logger.error(`❌ Payment ${id} permanently failed after ${attemptNumber} attempt(s)`);
          return final;

        } else {
          // Retry after backoff
          await this.repository.compareAndSwapStatus(
            id,
            PaymentStatus.PROCESSING,
            PaymentStatus.PENDING,
            {
              retryCount: nextRetryCount,
              attempts: [...payment.attempts, attempt],
            },
          );

          // Re-read updated payment
          payment = await this.repository.findById(id);

          const delay = this.retryStrategy.calculateDelay(nextRetryCount);
          this.logger.log(`Retrying payment ${id} in ${Math.round(delay)}ms...`);
          await new Promise((r) => setTimeout(r, delay));
        }
      }
    }
  }

  /**
   * Handle webhook callback from gateway — update payment state asynchronously.
   * Idempotent: duplicate callbacks with same data are no-ops.
   */
  async handleGatewayCallback(
    paymentId: string,
    transactionId: string,
    success: boolean,
    raw: Record<string, unknown>,
  ): Promise<void> {
    const payment = await this.repository.findById(paymentId);
    if (!payment) {
      this.logger.warn(`Webhook for unknown payment ${paymentId} — ignoring`);
      return;
    }

    // Duplicate callback guard
    if (payment.gatewayTransactionId === transactionId) {
      this.logger.warn(`Duplicate webhook for payment ${paymentId} txn ${transactionId} — ignoring`);
      return;
    }

    // Conflicting state guard — already terminal
    if (payment.status === PaymentStatus.SUCCESS || payment.status === PaymentStatus.FAILED) {
      this.logger.warn(
        `Webhook for already-terminal payment ${paymentId} [${payment.status}] — ignoring`,
      );
      return;
    }

    const newStatus = success ? PaymentStatus.SUCCESS : PaymentStatus.FAILED;
    await this.repository.compareAndSwapStatus(
      paymentId,
      payment.status,
      newStatus,
      {
        gatewayTransactionId: transactionId,
        gatewayResponse: raw,
        processedAt: success ? new Date() : undefined,
        failedAt: !success ? new Date() : undefined,
      },
    );

    this.logger.log(`Webhook processed for payment ${paymentId} → ${newStatus}`);
  }
}
