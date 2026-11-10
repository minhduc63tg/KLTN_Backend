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

describe('UsersService avatar removal', () => {
  const findUnique = jest.fn<(args: unknown) => Promise<unknown>>();
  const update = jest.fn<(args: unknown) => Promise<unknown>>();
  const deleteImage = jest.fn<(publicId: string) => Promise<void>>();
  const prisma = { user: { findUnique, update } } as unknown as PrismaService;
  const service = new UsersService(prisma, { deleteImage } as unknown as CloudinaryService);
  const record = {
    id: 'user-id',
    email: 'user@example.com',
    phone: null,
    avatarUrl: null,
    fullName: 'Test User',
    role: 'USER',
    createdAt: new Date('2026-09-23T12:00:00.000Z'),
    updatedAt: new Date('2026-09-23T12:00:00.000Z'),
  };

  beforeEach(() => {
    jest.clearAllMocks();
  });

  it('clears the stored avatar and deletes the Cloudinary image', async () => {
    findUnique.mockResolvedValue({ avatarPublicId: 'KLTN/profiles/old' });
    update.mockResolvedValue(record);
    deleteImage.mockResolvedValue(undefined);

    const result = await service.removeAvatar('user-id');

    expect(update).toHaveBeenCalledWith(
      expect.objectContaining({ data: { avatarUrl: null, avatarPublicId: null } }),
    );
    expect(deleteImage).toHaveBeenCalledWith('KLTN/profiles/old');
    expect(result.avatarUrl).toBeNull();
  });

  it('keeps the account update when Cloudinary cleanup fails', async () => {
    const warn = jest.spyOn(console, 'warn').mockImplementation(() => undefined);
    findUnique.mockResolvedValue({ avatarPublicId: 'KLTN/profiles/old' });
    update.mockResolvedValue(record);
    deleteImage.mockRejectedValue(new Error('boom'));

    await expect(service.removeAvatar('user-id')).resolves.toMatchObject({ id: 'user-id' });
    warn.mockRestore();
  });
});
