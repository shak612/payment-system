export enum PaymentStatus {
  PENDING = 'PENDING',
  PROCESSING = 'PROCESSING',
  SUCCESS = 'SUCCESS',
  FAILED = 'FAILED',
}

export enum PaymentCurrency {
  USD = 'USD',
  EUR = 'EUR',
  GBP = 'GBP',
  INR = 'INR',
}

export interface PaymentAttempt {
  attemptNumber: number;
  startedAt: Date;
  completedAt?: Date;
  status: 'SUCCESS' | 'FAILED' | 'TIMEOUT';
  gatewayTransactionId?: string;
  errorMessage?: string;
}

export interface Payment {
  id: string;
  idempotencyKey: string;
  amount: number;
  currency: PaymentCurrency;
  status: PaymentStatus;
  merchantId: string;
  customerId: string;
  description?: string;
  metadata?: Record<string, unknown>;

  // Retry tracking
  retryCount: number;
  maxRetries: number;

  // Gateway info
  gatewayTransactionId?: string;
  gatewayResponse?: Record<string, unknown>;

  // Attempt history (audit trail)
  attempts: PaymentAttempt[];

  // Timestamps
  createdAt: Date;
  updatedAt: Date;
  processedAt?: Date;
  failedAt?: Date;

  // Concurrency lock
  lockedAt?: Date;
  lockToken?: string;
}
