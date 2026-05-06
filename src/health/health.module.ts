import { Controller, Get, Post, Module } from '@nestjs/common';
import { ApiTags, ApiOperation, ApiResponse } from '@nestjs/swagger';
import { GatewayService } from '../gateway/gateway.service';
import { GatewayModule } from '../gateway/gateway.module';

@ApiTags('health')
@Controller('health')
export class HealthController {
  constructor(private readonly gateway: GatewayService) {}

  @Get()
  @ApiOperation({ summary: 'System health check' })
  @ApiResponse({ status: 200, description: 'System is healthy' })
  check(): Record<string, unknown> {
    return {
      status: 'ok',
      timestamp: new Date().toISOString(),
      uptime: process.uptime(),
      gateway: this.gateway.getCircuitStatus(),
    };
  }

  @Post('circuit-breaker/reset')
  @ApiOperation({
    summary: 'Reset circuit breaker (admin)',
    description: 'Force-resets the gateway circuit breaker to CLOSED state. Use carefully in production.',
  })
  @ApiResponse({ status: 200, description: 'Circuit breaker reset' })
  resetCircuit() {
    this.gateway.resetCircuit();
    return { message: 'Circuit breaker reset to CLOSED', timestamp: new Date().toISOString() };
  }
}

@Module({
  imports: [GatewayModule],
  controllers: [HealthController],
})
export class HealthModule {}
