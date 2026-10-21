import { ConfigService } from '@nestjs/config';
import { jest } from '@jest/globals';
import { PrismaService } from '../../database/prisma.service.js';
import { RequestThrottleService } from './request-throttle.service.js';

describe('Persistent recovery throttles', () => {
  it('claims a full rolling cooldown atomically, including across minute boundaries', async () => {
    const createMany = jest.fn<(...args: any[]) => Promise<any>>().mockResolvedValue({ count: 0 });
    const updateMany = jest
      .fn<(...args: any[]) => Promise<any>>()
      .mockResolvedValueOnce({ count: 1 })
      .mockResolvedValueOnce({ count: 0 });
    const service = new RequestThrottleService(
      { requestThrottle: { createMany, updateMany } } as unknown as PrismaService,
      { getOrThrow: () => 'test-secret' } as unknown as ConfigService,
    );
    await expect(service.cooldown('reset', 'private@example.com', 60)).resolves.toBe(true);
    await expect(service.cooldown('reset', 'private@example.com', 60)).resolves.toBe(false);
    expect(updateMany).toHaveBeenCalledWith(
      expect.objectContaining({
        where: expect.objectContaining({ expiresAt: { lte: expect.any(Date) } }),
      }),
    );
    expect(JSON.stringify(createMany.mock.calls)).not.toContain('private@example.com');
  });
  it('stores HMAC identifiers rather than raw email addresses/IPs and increments atomically', async () => {
    const upsert = jest.fn<(...args: any[]) => Promise<any>>().mockResolvedValue({ count: 2 });
    const service = new RequestThrottleService(
      { requestThrottle: { upsert } } as unknown as PrismaService,
      { getOrThrow: () => 'test-secret' } as unknown as ConfigService,
    );
    await expect(service.allow('reset-email', 'private@example.com', 1, 60)).resolves.toBe(false);
    expect(JSON.stringify(upsert.mock.calls)).not.toContain('private@example.com');
    expect(upsert).toHaveBeenCalledWith(
      expect.objectContaining({ update: { count: { increment: 1 } } }),
    );
    await expect(service.require('reset-ip', '127.0.0.1', 1, 60)).rejects.toMatchObject({
      status: 429,
    });
  });
});
