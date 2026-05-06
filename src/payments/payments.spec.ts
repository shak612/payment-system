import { Test, TestingModule } from '@nestjs/testing';
import { NotFoundException, ConflictException, BadRequestException } from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import { PaymentsService } from './services/payments.service';
import { PaymentRepository } from './repositories/payment.repository';
import { IdempotencyService } from './services/idempotency.service';
import { RetryStrategyService } from './services/retry-strategy.service';
import { GatewayService } from '../gateway/gateway.service';
import { Payment, PaymentStatus, PaymentCurrency } from './entities/payment.entity';

// ──────────────────── Helpers ────────────────────

function makePayment(overrides: Partial<Payment> = {}): Payment {
  return {
    id: 'pay_test001',
    idempotencyKey: 'idem_001',
    amount: 1000,
    currency: PaymentCurrency.USD,
    merchantId: 'merchant_01',
    customerId: 'customer_01',
    status: PaymentStatus.PENDING,
    retryCount: 0,
    maxRetries: 3,
    attempts: [],
    createdAt: new Date(),
    updatedAt: new Date(),
    ...overrides,
  };
}

function mockConfig(overrides: Record<string, unknown> = {}): Partial<ConfigService> {
  const defaults: Record<string, unknown> = {
    'payment.maxRetryAttempts': 3,
    'payment.retryBaseDelayMs': 10,   // Fast for tests
    'payment.retryMaxDelayMs': 100,
    'payment.idempotencyTtlSeconds': 86400,
    'gateway.successRate': 1,          // Succeeds by default
    'gateway.delayMinMs': 0,
    'gateway.delayMaxMs': 10,
    'gateway.timeoutMs': 5000,
    'circuitBreaker.threshold': 5,
    'circuitBreaker.timeoutMs': 30000,
    ...overrides,
  };
  // TO
  return { get: jest.fn().mockImplementation((key: string, def?: unknown) => defaults[key] ?? def) } as any;
}

// ──────────────────── Tests ────────────────────

describe('PaymentsService', () => {
  let service: PaymentsService;
  let repository: jest.Mocked<PaymentRepository>;
  let idempotency: jest.Mocked<IdempotencyService>;
  let retryStrategy: RetryStrategyService;
  let gateway: jest.Mocked<GatewayService>;
  let config: ConfigService;

  beforeEach(async () => {
    const module: TestingModule = await Test.createTestingModule({
      providers: [
        PaymentsService,
        {
          provide: PaymentRepository,
          useValue: {
            save: jest.fn(),
            findById: jest.fn(),
            findByIdempotencyKey: jest.fn(),
            findAll: jest.fn(),
            compareAndSwapStatus: jest.fn(),
            acquireLock: jest.fn(),
            releaseLock: jest.fn(),
            count: jest.fn(),
            countByStatus: jest.fn(),
          },
        },
        {
          provide: IdempotencyService,
          useValue: {
            getPaymentId: jest.fn(),
            register: jest.fn(),
            exists: jest.fn(),
          },
        },
        {
          provide: RetryStrategyService,
          useClass: RetryStrategyService,
        },
        {
          provide: GatewayService,
          useValue: {
            charge: jest.fn(),
            getCircuitStatus: jest.fn(),
            resetCircuit: jest.fn(),
          },
        },
        {
          provide: ConfigService,
          useValue: mockConfig(),
        },
      ],
    }).compile();

    service = module.get(PaymentsService);
    repository = module.get(PaymentRepository);
    idempotency = module.get(IdempotencyService);
    retryStrategy = module.get(RetryStrategyService);
    gateway = module.get(GatewayService);
    config = module.get(ConfigService);
  });

  // ── createPayment ──────────────────────────────────────────────

  describe('createPayment', () => {
    it('should create a new payment when idempotency key is fresh', async () => {
      const dto = {
        amount: 1000,
        currency: PaymentCurrency.USD,
        merchantId: 'merchant_01',
        customerId: 'customer_01',
      };
      const savedPayment = makePayment();

      idempotency.getPaymentId.mockReturnValue(null);
      repository.save.mockResolvedValue(savedPayment);
      idempotency.register.mockReturnValue(true);

      const result = await service.createPayment(dto as any, 'idem_001');

      expect(result).toEqual(savedPayment);
      expect(repository.save).toHaveBeenCalledTimes(1);
      expect(idempotency.register).toHaveBeenCalledWith('idem_001', savedPayment.id, 86400);
    });

    it('should return existing payment on duplicate idempotency key', async () => {
      const dto = {
        amount: 1000,
        currency: PaymentCurrency.USD,
        merchantId: 'merchant_01',
        customerId: 'customer_01',
      };
      const existing = makePayment({ status: PaymentStatus.SUCCESS });

      idempotency.getPaymentId.mockReturnValue('pay_test001');
      repository.findById.mockResolvedValue(existing);

      const result = await service.createPayment(dto as any, 'idem_001');

      expect(result).toEqual(existing);
      expect(repository.save).not.toHaveBeenCalled();
    });
  });

  // ── processPayment ─────────────────────────────────────────────

  describe('processPayment', () => {
    it('should process a payment successfully', async () => {
      const payment = makePayment();
      const processingPayment = makePayment({ status: PaymentStatus.PROCESSING });
      const successPayment = makePayment({
        status: PaymentStatus.SUCCESS,
        gatewayTransactionId: 'txn_abc',
      });

      repository.findById
        .mockResolvedValueOnce(payment)           // initial find
        .mockResolvedValueOnce(successPayment);   // after CAS to SUCCESS

      repository.acquireLock.mockResolvedValue(true);
      repository.releaseLock.mockResolvedValue(true);

      repository.compareAndSwapStatus
        .mockResolvedValueOnce({ success: true, payment: processingPayment }) // PENDING → PROCESSING
        .mockResolvedValueOnce({ success: true, payment: successPayment });   // PROCESSING → SUCCESS

      gateway.charge.mockResolvedValue({
        success: true,
        transactionId: 'txn_abc',
        raw: { outcome: 'authorized' },
      });

      const result = await service.processPayment('pay_test001');

      expect(result.status).toBe(PaymentStatus.SUCCESS);
      expect(gateway.charge).toHaveBeenCalledTimes(1);
    });

    it('should throw NotFoundException for unknown payment', async () => {
      repository.findById.mockResolvedValue(null);

      await expect(service.processPayment('pay_unknown')).rejects.toThrow(NotFoundException);
    });

    it('should skip processing for already-succeeded payment', async () => {
      repository.findById.mockResolvedValue(makePayment({ status: PaymentStatus.SUCCESS }));

      const result = await service.processPayment('pay_test001');

      expect(result.status).toBe(PaymentStatus.SUCCESS);
      expect(gateway.charge).not.toHaveBeenCalled();
    });

    it('should throw ConflictException for already-processing payment', async () => {
      repository.findById.mockResolvedValue(makePayment({ status: PaymentStatus.PROCESSING }));

      await expect(service.processPayment('pay_test001')).rejects.toThrow(ConflictException);
    });

    it('should throw BadRequestException when retries exhausted', async () => {
      repository.findById.mockResolvedValue(
        makePayment({ status: PaymentStatus.FAILED, retryCount: 3, maxRetries: 3 }),
      );

      await expect(service.processPayment('pay_test001')).rejects.toThrow(BadRequestException);
    });

    it('should throw ConflictException when lock cannot be acquired', async () => {
      repository.findById.mockResolvedValue(makePayment());
      repository.acquireLock.mockResolvedValue(false);

      await expect(service.processPayment('pay_test001')).rejects.toThrow(ConflictException);
    });

    it('should retry on gateway failure and eventually succeed', async () => {
      const payment = makePayment();
      const failedAttempt = makePayment({ status: PaymentStatus.PENDING, retryCount: 1 });
      const successPayment = makePayment({ status: PaymentStatus.SUCCESS, retryCount: 2 });

      repository.findById
        .mockResolvedValueOnce(payment)
        .mockResolvedValueOnce(failedAttempt)   // after first retry reset
        .mockResolvedValueOnce(successPayment); // final

      repository.acquireLock.mockResolvedValue(true);
      repository.releaseLock.mockResolvedValue(true);

      // CAS calls: PENDING→PROCESSING, PROCESSING→PENDING (retry), PENDING→PROCESSING, PROCESSING→SUCCESS
      repository.compareAndSwapStatus
        .mockResolvedValueOnce({ success: true, payment: makePayment({ status: PaymentStatus.PROCESSING }) })
        .mockResolvedValueOnce({ success: true, payment: failedAttempt })
        .mockResolvedValueOnce({ success: true, payment: makePayment({ status: PaymentStatus.PROCESSING, retryCount: 1 }) })
        .mockResolvedValueOnce({ success: true, payment: successPayment });

      // First call fails, second succeeds
      gateway.charge
        .mockResolvedValueOnce({ success: false, transactionId: null, error: new Error('TIMEOUT'), raw: {} })
        .mockResolvedValueOnce({ success: true, transactionId: 'txn_retry_ok', raw: {} });

      const result = await service.processPayment('pay_test001');

      expect(result.status).toBe(PaymentStatus.SUCCESS);
      expect(gateway.charge).toHaveBeenCalledTimes(2);
    });

    it('should permanently fail after max retries', async () => {
      const payment = makePayment({ retryCount: 0, maxRetries: 1 });
      const failedPayment = makePayment({ status: PaymentStatus.FAILED, retryCount: 1 });

      repository.findById
        .mockResolvedValueOnce(payment)
        .mockResolvedValueOnce(failedPayment);

      repository.acquireLock.mockResolvedValue(true);
      repository.releaseLock.mockResolvedValue(true);

      repository.compareAndSwapStatus
        .mockResolvedValueOnce({ success: true, payment: makePayment({ status: PaymentStatus.PROCESSING }) })
        .mockResolvedValueOnce({ success: true, payment: failedPayment });

      gateway.charge.mockResolvedValue({
        success: false,
        transactionId: null,
        error: new Error('GATEWAY_DECLINED'),
        raw: {},
      });

      const result = await service.processPayment('pay_test001');

      expect(result.status).toBe(PaymentStatus.FAILED);
      expect(gateway.charge).toHaveBeenCalledTimes(1);
    });

    it('should not retry non-retriable errors', async () => {
      const payment = makePayment({ maxRetries: 3 });
      const failedPayment = makePayment({ status: PaymentStatus.FAILED, retryCount: 1 });

      repository.findById
        .mockResolvedValueOnce(payment)
        .mockResolvedValueOnce(failedPayment);

      repository.acquireLock.mockResolvedValue(true);
      repository.releaseLock.mockResolvedValue(true);

      repository.compareAndSwapStatus
        .mockResolvedValueOnce({ success: true, payment: makePayment({ status: PaymentStatus.PROCESSING }) })
        .mockResolvedValueOnce({ success: true, payment: failedPayment });

      gateway.charge.mockResolvedValue({
        success: false,
        transactionId: null,
        error: new Error('INVALID_CARD'),
        raw: {},
      });

      const result = await service.processPayment('pay_test001');

      // Non-retriable — should fail immediately without retry
      expect(result.status).toBe(PaymentStatus.FAILED);
      expect(gateway.charge).toHaveBeenCalledTimes(1);
    });
  });

  // ── retryPayment ───────────────────────────────────────────────

  describe('retryPayment', () => {
    it('should reset FAILED payment to PENDING and process', async () => {
      const failedPayment = makePayment({ status: PaymentStatus.FAILED, retryCount: 1 });
      const pendingPayment = makePayment({ status: PaymentStatus.PENDING, retryCount: 1 });
      const successPayment = makePayment({ status: PaymentStatus.SUCCESS, retryCount: 2 });

      repository.findById
        .mockResolvedValueOnce(failedPayment)   // retryPayment check
        .mockResolvedValueOnce(pendingPayment)  // processPayment find
        .mockResolvedValueOnce(successPayment); // after success CAS

      repository.compareAndSwapStatus
        .mockResolvedValueOnce({ success: true, payment: pendingPayment })   // FAILED→PENDING
        .mockResolvedValueOnce({ success: true, payment: makePayment({ status: PaymentStatus.PROCESSING }) }) // PENDING→PROCESSING
        .mockResolvedValueOnce({ success: true, payment: successPayment });  // PROCESSING→SUCCESS

      repository.acquireLock.mockResolvedValue(true);
      repository.releaseLock.mockResolvedValue(true);

      gateway.charge.mockResolvedValue({
        success: true,
        transactionId: 'txn_retry_success',
        raw: {},
      });

      const result = await service.retryPayment('pay_test001');
      expect(result.status).toBe(PaymentStatus.SUCCESS);
    });

    it('should throw if payment is not FAILED', async () => {
      repository.findById.mockResolvedValue(makePayment({ status: PaymentStatus.PENDING }));

      await expect(service.retryPayment('pay_test001')).rejects.toThrow(BadRequestException);
    });

    it('should throw if retries exhausted', async () => {
      repository.findById.mockResolvedValue(
        makePayment({ status: PaymentStatus.FAILED, retryCount: 3, maxRetries: 3 }),
      );

      await expect(service.retryPayment('pay_test001')).rejects.toThrow(BadRequestException);
    });
  });

  // ── handleGatewayCallback ──────────────────────────────────────

  describe('handleGatewayCallback', () => {
    it('should update payment state on success callback', async () => {
      const payment = makePayment({ status: PaymentStatus.PROCESSING });
      repository.findById.mockResolvedValue(payment);
      repository.compareAndSwapStatus.mockResolvedValue({ success: true, payment });

      await service.handleGatewayCallback('pay_test001', 'txn_new', true, {});

      expect(repository.compareAndSwapStatus).toHaveBeenCalledWith(
        'pay_test001',
        PaymentStatus.PROCESSING,
        PaymentStatus.SUCCESS,
        expect.objectContaining({ gatewayTransactionId: 'txn_new' }),
      );
    });

    it('should ignore duplicate webhook (same transactionId)', async () => {
      const payment = makePayment({
        status: PaymentStatus.SUCCESS,
        gatewayTransactionId: 'txn_existing',
      });
      repository.findById.mockResolvedValue(payment);

      await service.handleGatewayCallback('pay_test001', 'txn_existing', true, {});

      expect(repository.compareAndSwapStatus).not.toHaveBeenCalled();
    });

    it('should ignore webhook for already-terminal payment', async () => {
      const payment = makePayment({ status: PaymentStatus.SUCCESS });
      repository.findById.mockResolvedValue(payment);

      await service.handleGatewayCallback('pay_test001', 'txn_new_001', true, {});

      expect(repository.compareAndSwapStatus).not.toHaveBeenCalled();
    });

    it('should ignore webhook for unknown payment', async () => {
      repository.findById.mockResolvedValue(null);

      await service.handleGatewayCallback('pay_unknown', 'txn_xyz', false, {});

      expect(repository.compareAndSwapStatus).not.toHaveBeenCalled();
    });
  });
});

// ──────────────────── RetryStrategyService Tests ────────────────────

describe('RetryStrategyService', () => {
  let service: RetryStrategyService;

  beforeEach(async () => {
    const module = await Test.createTestingModule({
      providers: [
        RetryStrategyService,
        { provide: ConfigService, useValue: mockConfig() },
      ],
    }).compile();
    service = module.get(RetryStrategyService);
  });

  it('should calculate exponentially increasing delays', () => {
    const d1 = service.calculateDelay(1, { baseDelayMs: 1000, maxDelayMs: 30000, jitter: false });
    const d2 = service.calculateDelay(2, { baseDelayMs: 1000, maxDelayMs: 30000, jitter: false });
    const d3 = service.calculateDelay(3, { baseDelayMs: 1000, maxDelayMs: 30000, jitter: false });

    expect(d1).toBe(1000);
    expect(d2).toBe(2000);
    expect(d3).toBe(4000);
  });

  it('should cap delay at maxDelayMs', () => {
    const delay = service.calculateDelay(10, { baseDelayMs: 1000, maxDelayMs: 5000, jitter: false });
    expect(delay).toBe(5000);
  });

  it('should not retry when max attempts reached', () => {
    expect(service.shouldRetry(3, 3)).toBe(false);
  });

  it('should retry when under max attempts', () => {
    expect(service.shouldRetry(2, 3)).toBe(true);
  });

  it('should not retry non-retriable errors', () => {
    expect(service.shouldRetry(0, 3, new Error('INVALID_CARD'))).toBe(false);
    expect(service.shouldRetry(0, 3, new Error('CARD_EXPIRED'))).toBe(false);
    expect(service.shouldRetry(0, 3, new Error('BLOCKED_CARD'))).toBe(false);
  });

  it('should retry retriable errors', () => {
    expect(service.shouldRetry(0, 3, new Error('GATEWAY_TIMEOUT'))).toBe(true);
    expect(service.shouldRetry(0, 3, new Error('CONNECTION_RESET'))).toBe(true);
  });
});

// ──────────────────── IdempotencyService Tests ────────────────────

describe('IdempotencyService', () => {
  let service: IdempotencyService;

  beforeEach(() => {
    service = new IdempotencyService();
  });

  it('should register and retrieve idempotency key', () => {
    service.register('key_001', 'pay_001');
    expect(service.getPaymentId('key_001')).toBe('pay_001');
  });

  it('should return null for unknown key', () => {
    expect(service.getPaymentId('key_unknown')).toBeNull();
  });

  it('should detect duplicate registration', () => {
    service.register('key_001', 'pay_001');
    const second = service.register('key_001', 'pay_002');
    expect(second).toBe(false);
    // Original should still be there
    expect(service.getPaymentId('key_001')).toBe('pay_001');
  });
});

// ──────────────────── PaymentRepository Tests ────────────────────

describe('PaymentRepository', () => {
  let repo: PaymentRepository;

  beforeEach(() => {
    repo = new PaymentRepository();
  });

  it('should save and retrieve a payment', async () => {
    const p = makePayment();
    await repo.save(p);
    const found = await repo.findById(p.id);
    expect(found).toMatchObject({ id: p.id, amount: p.amount });
  });

  it('should find payment by idempotency key', async () => {
    const p = makePayment();
    await repo.save(p);
    const found = await repo.findByIdempotencyKey(p.idempotencyKey);
    expect(found?.id).toBe(p.id);
  });

  it('should perform CAS correctly', async () => {
    const p = makePayment();
    await repo.save(p);

    const { success } = await repo.compareAndSwapStatus(
      p.id,
      PaymentStatus.PENDING,
      PaymentStatus.PROCESSING,
    );
    expect(success).toBe(true);

    const updated = await repo.findById(p.id);
    expect(updated?.status).toBe(PaymentStatus.PROCESSING);
  });

  it('should fail CAS when current status does not match', async () => {
    const p = makePayment({ status: PaymentStatus.PROCESSING });
    await repo.save(p);

    const { success } = await repo.compareAndSwapStatus(
      p.id,
      PaymentStatus.PENDING,  // Wrong expected status
      PaymentStatus.SUCCESS,
    );
    expect(success).toBe(false);
  });

  it('should acquire and release lock correctly', async () => {
    const p = makePayment();
    await repo.save(p);

    const acquired = await repo.acquireLock(p.id, 'token_abc', 5000);
    expect(acquired).toBe(true);

    const secondAcquire = await repo.acquireLock(p.id, 'token_def', 5000);
    expect(secondAcquire).toBe(false);

    await repo.releaseLock(p.id, 'token_abc');

    const thirdAcquire = await repo.acquireLock(p.id, 'token_ghi', 5000);
    expect(thirdAcquire).toBe(true);
  });

  it('should filter payments by status', async () => {
    await repo.save(makePayment({ id: 'p1', idempotencyKey: 'k1', status: PaymentStatus.PENDING }));
    await repo.save(makePayment({ id: 'p2', idempotencyKey: 'k2', status: PaymentStatus.SUCCESS }));
    await repo.save(makePayment({ id: 'p3', idempotencyKey: 'k3', status: PaymentStatus.FAILED }));

    const { data, total } = await repo.findAll({ status: PaymentStatus.PENDING, page: 1, limit: 20 });
    expect(total).toBe(1);
    expect(data[0].id).toBe('p1');
  });
});
