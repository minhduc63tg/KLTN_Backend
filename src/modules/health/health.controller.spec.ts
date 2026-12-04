import type { Request } from 'express';
import { HealthController } from './health.controller.js';

describe('HealthController', () => {
  it('returns an ok status with an ISO timestamp', () => {
    const response = new HealthController().check();

    expect(response.status).toBe('ok');
    expect(Number.isNaN(Date.parse(response.timestamp))).toBe(false);
  });

  it('reports the caller address and counts X-Forwarded-For entries without echoing them', () => {
    const controller = new HealthController();
    const request = (headers: Record<string, string | string[]>) =>
      ({
        ip: '203.0.113.7',
        headers,
        socket: { remoteAddress: '10.0.0.5' },
      }) as unknown as Request;

    expect(controller.clientIp(request({}))).toEqual({ ip: '203.0.113.7', forwardedForEntries: 0 });
    expect(controller.clientIp(request({ 'x-forwarded-for': '203.0.113.7, 10.1.2.3' }))).toEqual({
      ip: '203.0.113.7',
      forwardedForEntries: 2,
    });
    expect(
      controller.clientIp(request({ 'x-forwarded-for': ['203.0.113.7', '10.1.2.3, 10.4.5.6'] })),
    ).toEqual({ ip: '203.0.113.7', forwardedForEntries: 3 });
  });
});
