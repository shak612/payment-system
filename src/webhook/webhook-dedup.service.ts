import { Injectable, Logger } from '@nestjs/common';
import { v4 as uuidv4 } from 'uuid';

interface WebhookRecord {
  id: string;
  paymentId: string;
  transactionId: string;
  receivedAt: Date;
  processed: boolean;
  duplicate: boolean;
}

/**
 * Webhook deduplication service.
 * Tracks received callbacks to detect and ignore duplicates.
 *
 * In production: use Redis SET NX with TTL for distributed deduplication.
 */
@Injectable()
export class WebhookDeduplicationService {
  private readonly logger = new Logger(WebhookDeduplicationService.name);
  // key: `${paymentId}:${transactionId}`
  private readonly processed = new Map<string, WebhookRecord>();

  isDuplicate(paymentId: string, transactionId: string): boolean {
    const key = `${paymentId}:${transactionId}`;
    return this.processed.has(key);
  }

  record(paymentId: string, transactionId: string, duplicate: boolean): WebhookRecord {
    const key = `${paymentId}:${transactionId}`;
    const record: WebhookRecord = {
      id: uuidv4(),
      paymentId,
      transactionId,
      receivedAt: new Date(),
      processed: !duplicate,
      duplicate,
    };
    this.processed.set(key, record);
    return record;
  }

  getAll(): WebhookRecord[] {
    return Array.from(this.processed.values());
  }
}
