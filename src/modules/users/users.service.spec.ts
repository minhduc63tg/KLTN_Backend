import { jest } from '@jest/globals';
import { PrismaService } from '../../database/prisma.service.js';
import { CloudinaryService } from './cloudinary.service.js';
import { UsersService } from './users.service.js';

describe('UsersService registration OTP persistence', () => {
  const updateMany = jest.fn();
  const prisma = {
    user: { updateMany },
  } as unknown as PrismaService;
  const service = new UsersService(prisma, {} as CloudinaryService);

  beforeEach(() => {
    jest.clearAllMocks();
  });

  it('replaces an OTP only when the registration is unverified and cooldown elapsed', async () => {
    updateMany.mockResolvedValue({ count: 1 });
    const expiresAt = new Date('2026-09-23T12:05:00.000Z');
    const latestCooldownExpiry = new Date('2026-09-23T12:04:00.000Z');

    await expect(
      service.saveRegistrationOtpIfResendAllowed(
        'user-id',
        'new-hash',
        expiresAt,
        latestCooldownExpiry,
      ),
    ).resolves.toBe(true);
    expect(updateMany).toHaveBeenCalledWith({
      where: {
        id: 'user-id',
        emailVerifiedAt: null,
        OR: [
          { registrationOtpExpiresAt: null },
          { registrationOtpExpiresAt: { lte: latestCooldownExpiry } },
        ],
      },
      data: {
        registrationOtpHash: 'new-hash',
        registrationOtpExpiresAt: expiresAt,
        registrationOtpAttemptCount: 0,
      },
    });
  });

  it('clears only the OTP challenge that failed email delivery', async () => {
    updateMany.mockResolvedValue({ count: 1 });

    await service.clearRegistrationOtp('user-id', 'failed-hash');

    expect(updateMany).toHaveBeenCalledWith({
      where: {
        id: 'user-id',
        emailVerifiedAt: null,
        registrationOtpHash: 'failed-hash',
      },
      data: {
        registrationOtpHash: null,
        registrationOtpExpiresAt: null,
        registrationOtpAttemptCount: 0,
      },
    });
  });
});
