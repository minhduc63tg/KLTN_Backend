import { ConflictException, ForbiddenException, NotFoundException } from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import { JwtService } from '@nestjs/jwt';
import { jest } from '@jest/globals';
import { PrismaService } from '../../database/prisma.service.js';
import {
  AppendixStatus,
  ContractStatus,
  SignerStatus,
  SigningAuthorizationMethod,
} from '../../generated/prisma/enums.js';
import { CloudinaryService } from '../users/cloudinary.service.js';
import { OtpService } from '../auth/otp.service.js';
import { FinalArtifactsService } from '../final-artifacts/final-artifacts.service.js';
import { HashingService } from '../hashing/hashing.service.js';
import { SignersService } from './signers.service.js';

describe('SignersService', () => {
  const contractFindFirst = jest.fn();
  const contractUpdateMany = jest.fn();
  const contractVersionFindFirst = jest.fn();
  const appendixFindFirst = jest.fn();
  const signerCreate = jest.fn();
  const signerFindMany = jest.fn();
  const signerFindUnique = jest.fn();
  const signerUpdate = jest.fn();
  const signerUpdateMany = jest.fn();
  const userFindUnique = jest.fn();
  const auditLogCreate = jest.fn();
  const transaction = jest.fn(async (callback: (client: unknown) => Promise<unknown>) =>
    callback({
      contract: {
        findFirst: contractFindFirst,
        updateMany: contractUpdateMany,
      },
      contractVersion: { findFirst: contractVersionFindFirst },
      contractSigner: {
        create: signerCreate,
        update: signerUpdate,
      },
      auditLog: { create: auditLogCreate },
    }),
  );
  const prisma = {
    contract: { findFirst: contractFindFirst },
    contractVersion: { findFirst: contractVersionFindFirst },
    appendix: { findFirst: appendixFindFirst },
    contractSigner: {
      create: signerCreate,
      findMany: signerFindMany,
      findUnique: signerFindUnique,
      update: signerUpdate,
      updateMany: signerUpdateMany,
    },
    user: { findUnique: userFindUnique },
    $transaction: transaction,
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
  const otpService = {
    sendGuestInvitation,
    sendGuestOtp,
  } as unknown as OtpService;
  const uploadSignatureImage = jest.fn();
  const deleteSignatureImage = jest.fn();
  const downloadDocument = jest.fn();
  const cloudinaryService = {
    uploadSignatureImage,
    deleteSignatureImage,
    downloadDocument,
  } as unknown as CloudinaryService;
  const ensureForTarget = jest.fn();
  const finalArtifactsService = {
    ensureForTarget,
  } as unknown as FinalArtifactsService;
  const service = new SignersService(
    prisma,
    configService,
    jwtService,
    cloudinaryService,
    otpService,
    new HashingService(),
    finalArtifactsService,
  );

  const ownerId = '7a6d4551-94a7-4434-9c92-c169726399a7';
  const contractId = 'c5ba98bd-0ab4-4658-af11-83dad186251b';
  const versionId = '9a988707-c34e-4558-b593-d86ca25abc18';
  const signerId = '4ad9ad1f-f663-49a6-b4f8-b3b73cbe3b38';
  const appendixId = '8ecf2507-eb07-42bf-912e-a77124fc31b8';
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
    contractFindFirst.mockResolvedValue({
      id: contractId,
      status: ContractStatus.DRAFT,
    });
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
    expect(auditLogCreate).toHaveBeenCalledWith({
      data: expect.objectContaining({
        action: 'SIGNER_ADDED',
        actorId: ownerId,
      }),
    });
  });

  it('links a registered signer by normalized email without creating an invitation', async () => {
    contractFindFirst.mockResolvedValue({
      id: contractId,
      status: ContractStatus.DRAFT,
    });
    userFindUnique.mockResolvedValue({ id: ownerId });
    signerCreate.mockResolvedValue({ ...baseSigner, userId: ownerId });

    const result = await service.createForContract(contractId, ownerId, {
      fullName: 'Account Signer',
      email: 'Account@Example.com',
    });

    expect(result.invitationToken).toBeUndefined();
    expect(signerCreate).toHaveBeenCalledWith(
      expect.objectContaining({
        data: expect.objectContaining({
          userId: ownerId,
          email: 'account@example.com',
        }),
      }),
    );
  });

  it('allows adding a signer to a draft appendix after the contract was signed', async () => {
    appendixFindFirst.mockResolvedValue({
      id: appendixId,
      contractId,
      status: AppendixStatus.DRAFT,
      contract: { status: ContractStatus.SIGNED },
    });
    userFindUnique.mockResolvedValue({ id: ownerId });
    signerCreate.mockResolvedValue({
      ...baseSigner,
      appendixId,
      userId: ownerId,
    });

    const result = await service.createForAppendix(appendixId, ownerId, {
      fullName: 'Appendix Signer',
      email: 'appendix@example.com',
    });

    expect(result.signer.appendixId).toBe(appendixId);
    expect(signerCreate).toHaveBeenCalledWith(
      expect.objectContaining({
        data: expect.objectContaining({ contractId, appendixId }),
      }),
    );
  });

  it('blocks appendix signer changes while base contract signing is in progress', async () => {
    appendixFindFirst.mockResolvedValue({
      id: appendixId,
      contractId,
      status: AppendixStatus.DRAFT,
      contract: { status: ContractStatus.PENDING_SIGNATURE },
    });

    await expect(
      service.createForAppendix(appendixId, ownerId, {
        fullName: 'Appendix Signer',
        email: 'appendix@example.com',
      }),
    ).rejects.toMatchObject({
      response: expect.objectContaining({
        code: 'CONTRACT_APPENDICES_NOT_EDITABLE',
      }),
    });
    expect(signerCreate).not.toHaveBeenCalled();
  });

  it('freezes the explicitly selected version when contract signing starts', async () => {
    contractFindFirst.mockResolvedValue({
      id: contractId,
      status: ContractStatus.DRAFT,
      signingVersionId: null,
      _count: { signers: 2 },
    });
    contractVersionFindFirst.mockResolvedValue({ id: versionId });
    contractUpdateMany.mockResolvedValue({ count: 1 });

    await service.startContractSigning(contractId, ownerId, versionId);

    expect(contractVersionFindFirst).toHaveBeenCalledWith({
      where: { id: versionId, contractId },
      select: { id: true },
    });
    expect(contractUpdateMany).toHaveBeenCalledWith({
      where: {
        id: contractId,
        createdBy: ownerId,
        status: ContractStatus.DRAFT,
        signingVersionId: null,
      },
      data: {
        status: ContractStatus.PENDING_SIGNATURE,
        signingVersionId: versionId,
      },
    });
    expect(auditLogCreate).toHaveBeenCalledWith({
      data: expect.objectContaining({
        action: 'CONTRACT_SIGNING_STARTED',
        entityId: contractId,
      }),
    });
  });

  it('rejects a signing version that does not belong to the contract', async () => {
    contractFindFirst.mockResolvedValue({
      id: contractId,
      status: ContractStatus.DRAFT,
      signingVersionId: null,
      _count: { signers: 1 },
    });
    contractVersionFindFirst.mockResolvedValue(null);

    await expect(
      service.startContractSigning(contractId, ownerId, versionId),
    ).rejects.toBeInstanceOf(NotFoundException);
    expect(contractUpdateMany).not.toHaveBeenCalled();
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
      contract: {
        status: ContractStatus.PENDING_SIGNATURE,
        signingVersionId: versionId,
      },
      appendix: null,
    });

    const result = await service.requestGuestOtp({
      invitationToken: 'x'.repeat(43),
    });
    const storedData = signerUpdate.mock.calls[0]?.[0] as {
      data: { otpHash: string };
    };

    expect(result.developmentOtp).toMatch(/^\d{6}$/);
    expect(storedData.data.otpHash).toMatch(/^[a-f0-9]{64}$/);
    expect(JSON.stringify(storedData)).not.toContain(result.developmentOtp);
  });

  it('rejects signing authorization when no contract version was frozen', async () => {
    signerFindUnique.mockResolvedValue({
      ...baseSigner,
      invitationTokenHash: 'a'.repeat(64),
      invitationExpiresAt: new Date(Date.now() + 60_000),
      otpHash: null,
      otpExpiresAt: null,
      otpAttemptCount: 0,
      otpLastSentAt: null,
      contract: {
        status: ContractStatus.PENDING_SIGNATURE,
        signingVersionId: null,
      },
      appendix: null,
    });

    await expect(
      service.requestGuestOtp({ invitationToken: 'x'.repeat(43) }),
    ).rejects.toBeInstanceOf(ConflictException);
    expect(signerUpdate).not.toHaveBeenCalled();
  });

  it('rejects a registered signature when the signer row belongs to another account', async () => {
    signerFindUnique.mockResolvedValue({
      userId: 'cf28233a-2243-44fb-a099-f765e4c99a15',
    });

    await expect(
      service.signAsRegistered(
        signerId,
        ownerId,
        { consent: true },
        { buffer: Buffer.from('signature') } as Express.Multer.File,
        { ipAddress: '127.0.0.1', userAgent: 'Jest' },
      ),
    ).rejects.toBeInstanceOf(ForbiddenException);
  });

  it('returns the frozen document context and server-authoritative signing capability', async () => {
    const fileHash = `0x${'a'.repeat(64)}`;
    signerFindMany.mockResolvedValue([
      {
        ...baseSigner,
        userId: ownerId,
        contract: {
          code: 'HD-001',
          title: 'Service contract',
          status: ContractStatus.PENDING_SIGNATURE,
          signingVersionId: versionId,
          signingVersion: {
            id: versionId,
            versionNumber: 2,
            fileHash,
            filePublicId: 'KLTN/contracts/source',
          },
        },
        appendix: null,
      },
    ]);

    const [assignment] = await service.listMine(ownerId);

    expect(assignment.canSign).toBe(true);
    expect(assignment.document).toEqual(
      expect.objectContaining({
        type: 'CONTRACT',
        code: 'HD-001',
        title: 'Service contract',
        versionId,
        versionNumber: 2,
        fileHash,
      }),
    );
  });

  it('streams only the frozen bytes whose hash matches for the assigned account', async () => {
    const file = Buffer.from('%PDF-1.7 signing document');
    const fileHash = new HashingService().hashBuffer(file);
    signerFindUnique.mockResolvedValue({
      ...baseSigner,
      userId: ownerId,
      contract: {
        code: 'HD-001',
        title: 'Service contract',
        status: ContractStatus.PENDING_SIGNATURE,
        signingVersionId: versionId,
        signingVersion: {
          id: versionId,
          versionNumber: 1,
          fileHash,
          filePublicId: 'KLTN/contracts/source',
        },
      },
      appendix: null,
    });
    downloadDocument.mockResolvedValue(file);

    const result = await service.getRegisteredSigningDocument(signerId, ownerId);

    expect(downloadDocument).toHaveBeenCalledWith('KLTN/contracts/source');
    expect(result).toEqual({
      buffer: file,
      mimeType: 'application/pdf',
      fileName: `signing-document-${contractId}.pdf`,
    });
  });

  it('persists immutable evidence and finalizes after the last registered signature', async () => {
    const signature = Buffer.from(
      'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mNk+A8AAQUBAScY42YAAAAASUVORK5CYII=',
      'base64',
    );
    const sourceDocumentHash = `0x${'a'.repeat(64)}`;
    const signingEvidenceCreate = jest.fn().mockResolvedValue({});
    const auditLogCreate = jest.fn().mockResolvedValue({});
    const signerTransactionFindUnique = jest.fn().mockResolvedValue({
      ...baseSigner,
      userId: ownerId,
      contract: {
        status: ContractStatus.PENDING_SIGNATURE,
        signingVersionId: versionId,
        signingVersion: { fileHash: sourceDocumentHash },
      },
      appendix: null,
    });
    const signedRecord = {
      ...baseSigner,
      userId: ownerId,
      status: SignerStatus.SIGNED,
      signatureImageUrl: 'https://res.cloudinary.com/demo/image/upload/signature.png',
      signedAt: new Date(),
    };
    signerFindUnique.mockResolvedValue({ userId: ownerId });
    uploadSignatureImage.mockResolvedValue({
      secure_url: signedRecord.signatureImageUrl,
      public_id: 'KLTN/signatures/signer',
    });
    transaction.mockImplementationOnce(async (callback: (client: unknown) => Promise<unknown>) =>
      callback({
        contractSigner: {
          findUnique: signerTransactionFindUnique,
          updateMany: jest.fn().mockResolvedValue({ count: 1 }),
          count: jest.fn().mockResolvedValue(0),
          findUniqueOrThrow: jest.fn().mockResolvedValue(signedRecord),
        },
        signingEvidence: { create: signingEvidenceCreate },
        auditLog: { create: auditLogCreate },
        contract: { update: jest.fn().mockResolvedValue({}) },
      }),
    );
    ensureForTarget.mockResolvedValue(undefined);

    const result = await service.signAsRegistered(
      signerId,
      ownerId,
      { consent: true },
      { buffer: signature } as Express.Multer.File,
      { ipAddress: '127.0.0.1', userAgent: 'Jest browser' },
    );

    expect(signingEvidenceCreate).toHaveBeenCalledWith({
      data: expect.objectContaining({
        signerId,
        contractId,
        sourceDocumentHash,
        signatureImageHash: new HashingService().hashBuffer(signature),
        signaturePublicId: 'KLTN/signatures/signer',
        authorizationMethod: SigningAuthorizationMethod.ACCOUNT_SESSION,
        ipAddress: '127.0.0.1',
        userAgent: 'Jest browser',
      }),
    });
    expect(auditLogCreate).toHaveBeenCalled();
    expect(ensureForTarget).toHaveBeenCalledWith({ contractId });
    expect(result.status).toBe(SignerStatus.SIGNED);
  });
});
