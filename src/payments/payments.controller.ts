import {
  Controller,
  Get,
  Post,
  Param,
  Body,
  Query,
  Headers,
  HttpCode,
  HttpStatus,
  BadRequestException,
} from '@nestjs/common';
import {
  ApiTags,
  ApiOperation,
  ApiResponse,
  ApiParam,
  ApiHeader,
  ApiQuery,
} from '@nestjs/swagger';
import { PaymentsService } from './services/payments.service';
import {
  CreatePaymentDto,
  PaymentResponseDto,
  PaymentListResponseDto,
  PaymentQueryDto,
} from './dto/payment.dto';

@ApiTags('payments')
@Controller('payments')
export class PaymentsController {
  constructor(private readonly paymentsService: PaymentsService) {}

  // ─────────────────────── POST /payments ───────────────────────

  @Post()
  @HttpCode(HttpStatus.CREATED)
  @ApiOperation({
    summary: 'Initiate a payment',
    description: `
Creates a new payment in PENDING state.

**Idempotency**: Supply a unique \`x-idempotency-key\` header. Repeated requests with the
same key return the original payment without creating duplicates.

**Flow**: PENDING → (call POST /payments/:id/process) → PROCESSING → SUCCESS | FAILED
    `,
  })
  @ApiHeader({
    name: 'x-idempotency-key',
    description: 'Unique key to prevent duplicate payments (UUID recommended)',
    required: true,
    example: '550e8400-e29b-41d4-a716-446655440000',
  })
  @ApiResponse({ status: 201, description: 'Payment created', type: PaymentResponseDto })
  @ApiResponse({ status: 400, description: 'Invalid request body' })
  @ApiResponse({ status: 409, description: 'Conflict (idempotency key reuse with different payload)' })
  async createPayment(
    @Body() dto: CreatePaymentDto,
    @Headers('x-idempotency-key') idempotencyKey: string,
  ): Promise<PaymentResponseDto> {
    if (!idempotencyKey) {
      throw new BadRequestException('x-idempotency-key header is required');
    }
    return this.paymentsService.createPayment(dto, idempotencyKey) as any;
  }

  // ─────────────────── POST /payments/:id/process ───────────────

  @Post(':id/process')
  @HttpCode(HttpStatus.OK)
  @ApiOperation({
    summary: 'Process a payment',
    description: `
Submits a PENDING payment to the external gateway.

- Acquires a concurrency lock (prevents parallel processing)
- Calls the gateway with configurable timeout
- On failure: retries with **exponential backoff** up to \`maxRetries\` times
- On success: transitions to SUCCESS
- On exhaustion: transitions to FAILED permanently
    `,
  })
  @ApiParam({ name: 'id', description: 'Payment ID', example: 'pay_abc123456789' })
  @ApiResponse({ status: 200, description: 'Payment processed (SUCCESS or FAILED after retries)', type: PaymentResponseDto })
  @ApiResponse({ status: 404, description: 'Payment not found' })
  @ApiResponse({ status: 409, description: 'Payment is already being processed (concurrent request)' })
  async processPayment(@Param('id') id: string): Promise<PaymentResponseDto> {
    return this.paymentsService.processPayment(id) as any;
  }

  // ─────────────────── POST /payments/:id/retry ─────────────────

  @Post(':id/retry')
  @HttpCode(HttpStatus.OK)
  @ApiOperation({
    summary: 'Manually retry a failed payment',
    description: `
Allows a FAILED payment to be retried manually (e.g., after resolving a transient issue).

- Only available for FAILED payments that haven't exhausted all retries
- Resets state to PENDING and runs the processing cycle again
    `,
  })
  @ApiParam({ name: 'id', description: 'Payment ID' })
  @ApiResponse({ status: 200, description: 'Retry initiated', type: PaymentResponseDto })
  @ApiResponse({ status: 400, description: 'Payment cannot be retried (wrong state or exhausted)' })
  @ApiResponse({ status: 404, description: 'Payment not found' })
  async retryPayment(@Param('id') id: string): Promise<PaymentResponseDto> {
    return this.paymentsService.retryPayment(id) as any;
  }

  // ─────────────────────── GET /payments ────────────────────────

  @Get()
  @ApiOperation({
    summary: 'List all payments',
    description: 'Returns a paginated list of payments. Filterable by status, merchantId, customerId.',
  })
  @ApiResponse({ status: 200, description: 'Paginated payment list', type: PaymentListResponseDto })
  async findAll(@Query() query: PaymentQueryDto): Promise<PaymentListResponseDto> {
    return this.paymentsService.findAll(query) as any;
  }

  // ─────────────────── GET /payments/stats ──────────────────────

  @Get('stats')
  @ApiOperation({
    summary: 'Payment statistics',
    description: 'Returns payment counts grouped by status.',
  })
  @ApiResponse({
    status: 200,
    description: 'Status counts',
    schema: {
      example: { PENDING: 3, PROCESSING: 1, SUCCESS: 42, FAILED: 7 },
    },
  })
  async getStats(): Promise<Record<string, number>> {
    return this.paymentsService.getStats();
  }

  // ─────────────────── GET /payments/:id ────────────────────────

  @Get(':id')
  @ApiOperation({ summary: 'Get a payment by ID' })
  @ApiParam({ name: 'id', description: 'Payment ID', example: 'pay_abc123456789' })
  @ApiResponse({ status: 200, description: 'Payment found', type: PaymentResponseDto })
  @ApiResponse({ status: 404, description: 'Payment not found' })
  async findById(@Param('id') id: string): Promise<PaymentResponseDto> {
    return this.paymentsService.findById(id) as any;
  }
}
