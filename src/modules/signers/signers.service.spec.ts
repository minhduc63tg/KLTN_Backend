import { ForbiddenException } from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import { JwtService } from '@nestjs/jwt';
import { jest } from '@jest/globals';
import { PrismaService } from '../../database/prisma.service.js';
import { ContractStatus, SignerStatus } from '../../generated/prisma/enums.js';
import { CloudinaryService } from '../users/cloudinary.service.js';
import { OtpService } from '../auth/otp.service.js';
import { SignersService } from './signers.service.js';

describe('SignersService', () => {
  const contractFindFirst = jest.fn();
  const signerCreate = jest.fn();
  const signerFindUnique = jest.fn();
  const signerUpdate = jest.fn();
  const signerUpdateMany = jest.fn();
  const userFindUnique = jest.fn();
  const prisma = {
    contract: { findFirst: contractFindFirst },
    contractSigner: {
      create: signerCreate,
      findUnique: signerFindUnique,
      update: signerUpdate,
      updateMany: signerUpdateMany,
    },
    user: { findUnique: userFindUnique },
  } as unknown as PrismaService;
  const configuration: Record<string, unknown> = {
    JWT_REFRESH_SECRET: 'refresh-secret-with-at-least-32-characters',
    OTP_TTL_SECONDS: 300,
    OTP_RESEND_COOLDOWN_SECONDS: 60,
    OTP_MAX_ATTEMPTS: 5,
    SIGNING_INVITATION_TTL_HOURS: 72,
    GUEST_SIGNING_TOKEN_EXPIRES_IN: '10m',
    OTP_EXPOSE_IN_RESPONSE: true,
  };
  const configService = {
    getOrThrow: jest.fn((key: string) => configuration[key]),
    get: jest.fn((key: string, fallback: unknown) => configuration[key] ?? fallback),
  } as unknown as ConfigService;
  const jwtService = {
    signAsync: jest.fn(async () => 'scoped-guest-token'),
    decode: jest.fn(() => ({ exp: Math.floor(Date.now() / 1000) + 600 })),
  } as unknown as JwtService;
  const sendGuestInvitation = jest.fn();
  const sendGuestOtp = jest.fn();
  const otpService = { sendGuestInvitation, sendGuestOtp } as unknown as OtpService;
  const uploadSignatureImage = jest.fn();
  const cloudinaryService = { uploadSignatureImage } as unknown as CloudinaryService;
  const service = new SignersService(
    prisma,
    configService,
    jwtService,
    cloudinaryService,
    otpService,
  );

  const ownerId = '7a6d4551-94a7-4434-9c92-c169726399a7';
  const contractId = 'c5ba98bd-0ab4-4658-af11-83dad186251b';
  const signerId = '4ad9ad1f-f663-49a6-b4f8-b3b73cbe3b38';
  const baseSigner = {
    id: signerId,
    contractId,
    appendixId: null,
    userId: null,
    fullName: 'Guest Signer',
    email: 'guest@example.com',
    signerRole: null,
    status: SignerStatus.PENDING,
    signatureImageUrl: null,
    signedAt: null,
    createdAt: new Date(),
    updatedAt: new Date(),
  };

  beforeEach(() => jest.clearAllMocks());

  it('returns a one-time invitation for a guest while storing only its hash', async () => {
    contractFindFirst.mockResolvedValue({ id: contractId, status: ContractStatus.DRAFT });
    userFindUnique.mockResolvedValue(null);
    signerCreate.mockResolvedValue(baseSigner);

    const result = await service.createForContract(contractId, ownerId, {
      fullName: ' Guest Signer ',
      email: 'guest@example.com',
    });

    expect(result.invitationToken).toMatch(/^[A-Za-z0-9_-]{43}$/);
    expect(signerCreate).toHaveBeenCalledWith(
      expect.objectContaining({
        data: expect.objectContaining({
          invitationTokenHash: expect.stringMatching(/^[a-f0-9]{64}$/),
        }),
      }),
    );
    expect(JSON.stringify(signerCreate.mock.calls[0])).not.toContain(result.invitationToken);
    expect(sendGuestInvitation).toHaveBeenCalledWith(
      baseSigner.email,
      baseSigner.fullName,
      result.invitationToken,
      expect.any(Date),
    );
  });

  it('links a registered signer by normalized email without creating an invitation', async () => {
    contractFindFirst.mockResolvedValue({ id: contractId, status: ContractStatus.DRAFT });
    userFindUnique.mockResolvedValue({ id: ownerId });
    signerCreate.mockResolvedValue({ ...baseSigner, userId: ownerId });

    const result = await service.createForContract(contractId, ownerId, {
      fullName: 'Account Signer',
      email: 'Account@Example.com',
    });

    expect(result.invitationToken).toBeUndefined();
    expect(signerCreate).toHaveBeenCalledWith(
      expect.objectContaining({
        data: expect.objectContaining({ userId: ownerId, email: 'account@example.com' }),
      }),
    );
  });

  it('stores a keyed OTP hash and never the plaintext OTP', async () => {
    signerFindUnique.mockResolvedValue({
      ...baseSigner,
      invitationTokenHash: 'a'.repeat(64),
      invitationExpiresAt: new Date(Date.now() + 60_000),
      otpHash: null,
      otpExpiresAt: null,
      otpAttemptCount: 0,
      otpLastSentAt: null,
      contract: { status: ContractStatus.PENDING_SIGNATURE },
      appendix: null,
    });

    const result = await service.requestGuestOtp({ invitationToken: 'x'.repeat(43) });
    const storedData = signerUpdate.mock.calls[0]?.[0] as {
      data: { otpHash: string };
    };

    expect(result.developmentOtp).toMatch(/^\d{6}$/);
    expect(storedData.data.otpHash).toMatch(/^[a-f0-9]{64}$/);
    expect(JSON.stringify(storedData)).not.toContain(result.developmentOtp);
  });

  it('rejects a registered signature when the signer row belongs to another account', async () => {
    signerFindUnique.mockResolvedValue({ userId: 'cf28233a-2243-44fb-a099-f765e4c99a15' });

    await expect(
      service.signAsRegistered(
        signerId,
        ownerId,
        { buffer: Buffer.from('signature') } as Express.Multer.File,
      ),
    ).rejects.toBeInstanceOf(ForbiddenException);
  });
});
