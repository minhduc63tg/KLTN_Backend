import { Controller, Get, Req } from '@nestjs/common';
import { ApiOkResponse, ApiOperation, ApiTags } from '@nestjs/swagger';
import type { Request } from 'express';

interface HealthResponse {
  status: 'ok';
  timestamp: string;
}

interface ClientIpResponse {
  ip: string | null;
  forwardedForEntries: number;
}

@ApiTags('health')
@Controller('health')
export class HealthController {
  @Get()
  @ApiOperation({ summary: 'Check whether the API process is running' })
  @ApiOkResponse({
    schema: {
      example: {
        status: 'ok',
        timestamp: '2026-09-02T00:00:00.000Z',
      },
    },
  })
  check(): HealthResponse {
    return {
      status: 'ok',
      timestamp: new Date().toISOString(),
    };
  }

  /**
   * Shows the caller's own address as the API sees it, and how many X-Forwarded-For entries
   * reached it, so TRUST_PROXY can be set to the number of proxies in front of the API.
   * The header's contents (proxy addresses) are not returned.
   */
  @Get('client-ip')
  @ApiOperation({
    summary: 'Show the caller address as seen by the API (proxy configuration check)',
  })
  @ApiOkResponse({ schema: { example: { ip: '203.0.113.7', forwardedForEntries: 1 } } })
  clientIp(@Req() request: Request): ClientIpResponse {
    const header = request.headers['x-forwarded-for'];
    const values = Array.isArray(header) ? header : header ? [header] : [];
    const forwardedForEntries = values
      .flatMap((value) => value.split(','))
      .filter((entry) => entry.trim() !== '').length;
    return { ip: request.ip ?? request.socket.remoteAddress ?? null, forwardedForEntries };
  }
}
