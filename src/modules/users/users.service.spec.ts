import { jest } from '@jest/globals';
import { PrismaService } from '../../database/prisma.service.js';
import { InvitationDeliveryStatus, SignerStatus } from '../../generated/prisma/enums.js';
import { CloudinaryService } from './cloudinary.service.js';
import { UsersService } from './users.service.js';

describe('UsersService registration OTP persistence', () => {
  const updateMany = jest.fn();
  const signerUpdateMany = jest.fn();
  const transaction = jest.fn(async (callback: (client: unknown) => Promise<unknown>) =>
    callback({
      user: { updateMany },
      contractSigner: { updateMany: signerUpdateMany },
    }),
  );
  const prisma = {
    user: { updateMany },
    $transaction: transaction,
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

  it('claims pending guest signing assignments after email verification', async () => {
    updateMany.mockResolvedValue({ count: 1 });
    signerUpdateMany.mockResolvedValue({ count: 2 });
    const now = new Date('2026-09-23T12:05:00.000Z');

    await expect(
      service.verifyRegistrationEmail('user-id', 'guest@example.com', 'otp-hash', now),
    ).resolves.toBe(true);

    expect(signerUpdateMany).toHaveBeenCalledWith({
      where: {
        userId: null,
        email: 'guest@example.com',
        status: {
          in: [SignerStatus.PENDING, SignerStatus.OTP_VERIFIED, SignerStatus.EXPIRED],
        },
      },
      data: expect.objectContaining({
        userId: 'user-id',
        status: SignerStatus.PENDING,
        invitationDeliveryStatus: InvitationDeliveryStatus.NOT_REQUIRED,
        invitationTokenHash: null,
        otpHash: null,
      }),
    });
  });
});
