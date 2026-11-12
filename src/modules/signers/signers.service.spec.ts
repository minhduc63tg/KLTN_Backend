import { ConflictException, ForbiddenException, NotFoundException } from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import { JwtService } from '@nestjs/jwt';
import { jest } from '@jest/globals';
import { PrismaService } from '../../database/prisma.service.js';
import {
  AppendixStatus,
  ContractStatus,
  InvitationDeliveryStatus,
  SignatureFormat,
  SignerStatus,
  SigningAuthorizationMethod,
} from '../../generated/prisma/enums.js';
import { CloudinaryService } from '../users/cloudinary.service.js';
import { OtpService } from '../auth/otp.service.js';
import { FinalArtifactsService } from '../final-artifacts/final-artifacts.service.js';
import { HashingService } from '../hashing/hashing.service.js';
import type { PadesSigningService } from '../final-artifacts/pades-signing.service.js';
import { SignersService } from './signers.service.js';

describe('SignersService', () => {
  const contractFindFirst = jest.fn();
  const contractUpdateMany = jest.fn();
  const contractVersionFindFirst = jest.fn();
  const appendixFindFirst = jest.fn();
  const appendixUpdateMany = jest.fn();
  const signerCreate = jest.fn();
  const signerCount = jest.fn();
  const signerDeleteMany = jest.fn();
  const signerFindFirst = jest.fn();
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
      appendix: {
        findFirst: appendixFindFirst,
        updateMany: appendixUpdateMany,
      },
      contractSigner: {
        count: signerCount,
        findUnique: signerFindUnique,
        findUniqueOrThrow: signerFindUnique,
        create: signerCreate,
        deleteMany: signerDeleteMany,
        findMany: signerFindMany,
        update: signerUpdate,
        updateMany: signerUpdateMany,
      },
      auditLog: { create: auditLogCreate },
    }),
  );
  const prisma = {
    contract: { findFirst: contractFindFirst },
    contractVersion: { findFirst: contractVersionFindFirst },
    appendix: { findFirst: appendixFindFirst },
    contractSigner: {
      count: signerCount,
      create: signerCreate,
      findFirst: signerFindFirst,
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
    verifyAsync: jest.fn(),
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
  const deleteDocument = jest.fn();
  const cloudinaryService = {
    uploadSignatureImage,
    deleteSignatureImage,
    downloadDocument,
    deleteDocument,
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
    invitationDeliveryStatus: InvitationDeliveryStatus.NOT_SENT,
    invitationDeliveryAttempts: 0,
    invitationDeliveryError: null,
    invitationExpiresAt: null,
    documentViewedAt: null,
    viewedDocumentHash: null,
    signatureImageUrl: null,
    signedAt: null,
    createdAt: new Date(),
    updatedAt: new Date(),
  };

  beforeEach(() => {
    jest.clearAllMocks();
    contractUpdateMany.mockResolvedValue({ count: 1 });
    appendixUpdateMany.mockResolvedValue({ count: 1 });
    signerCount.mockResolvedValue(1);
    signerDeleteMany.mockResolvedValue({ count: 1 });
    signerFindMany.mockResolvedValue([]);
    signerUpdateMany.mockResolvedValue({ count: 1 });
  });

  it('queues a guest invitation until the signing process starts', async () => {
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

    expect(result.invitationToken).toBeUndefined();
    expect(signerCreate).toHaveBeenCalledWith(
      expect.objectContaining({
        data: expect.objectContaining({
          invitationDeliveryStatus: InvitationDeliveryStatus.NOT_SENT,
        }),
      }),
    );
    expect(signerCreate.mock.calls[0]?.[0].data.invitationTokenHash).toBeUndefined();
    expect(sendGuestInvitation).not.toHaveBeenCalled();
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

  it('rejects adding a contract signer when signing wins after the draft precheck', async () => {
    contractFindFirst.mockResolvedValue({
      id: contractId,
      status: ContractStatus.DRAFT,
    });
    userFindUnique.mockResolvedValue({ id: ownerId });
    contractUpdateMany.mockResolvedValueOnce({ count: 0 });

    await expect(
      service.createForContract(contractId, ownerId, {
        fullName: 'Late signer',
        email: 'late@example.com',
      }),
    ).rejects.toMatchObject({
      response: expect.objectContaining({ code: 'CONTRACT_NOT_EDITABLE' }),
    });
    expect(signerCreate).not.toHaveBeenCalled();
  });

  it('rejects removing a signer when signing wins after the draft precheck', async () => {
    signerFindFirst.mockResolvedValue({
      ...baseSigner,
      invitationTokenHash: null,
      invitationExpiresAt: null,
      otpHash: null,
      otpExpiresAt: null,
      otpAttemptCount: 0,
      otpLastSentAt: null,
      contract: {
        status: ContractStatus.DRAFT,
        signingVersionId: null,
        archivedAt: null,
        signingVersion: null,
      },
      appendix: null,
    });
    contractUpdateMany.mockResolvedValueOnce({ count: 0 });

    await expect(service.remove(signerId, ownerId)).rejects.toMatchObject({
      response: expect.objectContaining({ code: 'CONTRACT_NOT_EDITABLE' }),
    });
    expect(signerDeleteMany).not.toHaveBeenCalled();
  });

  it('freezes the explicitly selected version when contract signing starts', async () => {
    contractFindFirst.mockResolvedValue({
      id: contractId,
      code: 'HD-001',
      title: 'Service contract',
      status: ContractStatus.DRAFT,
      signingVersionId: null,
      _count: { signers: 2 },
    });
    contractVersionFindFirst.mockResolvedValue({ id: versionId });
    contractUpdateMany.mockResolvedValue({ count: 1 });
    signerFindMany.mockResolvedValueOnce([
      { id: signerId, email: baseSigner.email, fullName: baseSigner.fullName },
    ]);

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
        archivedAt: null,
      },
      data: {
        status: ContractStatus.PENDING_SIGNATURE,
        signingVersionId: versionId,
        // New signing sessions use certificate-based PAdES signatures by default.
        signatureFormat: SignatureFormat.PADES,
      },
    });
    expect(auditLogCreate).toHaveBeenCalledWith({
      data: expect.objectContaining({
        action: 'CONTRACT_SIGNING_STARTED',
        entityId: contractId,
      }),
    });
    expect(signerCount).toHaveBeenCalledWith({
      where: { contractId, appendixId: null },
    });
    expect(sendGuestInvitation).toHaveBeenCalledWith(
      baseSigner.email,
      baseSigner.fullName,
      expect.stringMatching(/^[A-Za-z0-9_-]{43}$/),
      expect.any(Date),
      {
        type: 'CONTRACT',
        code: 'HD-001',
        title: 'Service contract',
      },
    );
    expect(signerUpdateMany).toHaveBeenCalledWith(
      expect.objectContaining({
        where: expect.objectContaining({ id: signerId }),
        data: expect.objectContaining({
          invitationDeliveryStatus: InvitationDeliveryStatus.SENT,
          invitationDeliveryAttempts: { increment: 1 },
        }),
      }),
    );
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

  it('locks the parent contract before freezing the appendix signer snapshot', async () => {
    appendixFindFirst.mockResolvedValue({
      id: appendixId,
      contractId,
      status: AppendixStatus.DRAFT,
      contract: { status: ContractStatus.SIGNED },
    });
    signerCount.mockResolvedValueOnce(2);

    await service.startAppendixSigning(appendixId, ownerId);

    expect(contractUpdateMany).toHaveBeenCalledWith({
      where: {
        id: contractId,
        createdBy: ownerId,
        status: {
          in: [ContractStatus.DRAFT, ContractStatus.SIGNED, ContractStatus.ACTIVE],
        },
        archivedAt: null,
      },
      data: { updatedAt: expect.any(Date) },
    });
    expect(appendixUpdateMany).toHaveBeenCalledWith({
      where: {
        id: appendixId,
        status: AppendixStatus.DRAFT,
        archivedAt: null,
        contract: {
          status: {
            in: [ContractStatus.DRAFT, ContractStatus.SIGNED, ContractStatus.ACTIVE],
          },
        },
      },
      data: { status: AppendixStatus.PENDING_SIGNATURE, signatureFormat: SignatureFormat.PADES },
    });
    expect(signerCount).toHaveBeenCalledWith({ where: { appendixId } });
    expect(contractUpdateMany.mock.invocationCallOrder[0]).toBeLessThan(
      appendixUpdateMany.mock.invocationCallOrder[0]!,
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
      contract: {
        status: ContractStatus.PENDING_SIGNATURE,
        signingVersionId: versionId,
      },
      appendix: null,
    });

    const result = await service.requestGuestOtp({
      invitationToken: 'x'.repeat(43),
    });
    const storedData = signerUpdateMany.mock.calls[0]?.[0] as {
      data: { otpHash: string };
    };

    expect(result.developmentOtp).toMatch(/^\d{6}$/);
    expect(storedData.data.otpHash).toMatch(/^[a-f0-9]{64}$/);
    expect(storedData.data).toEqual(expect.objectContaining({ status: SignerStatus.PENDING }));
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

    const response = await service.listMine(ownerId);
    const [assignment] = response.data;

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
    expect(response).toMatchObject({ page: 1, limit: 20, total: 1, totalPages: 1 });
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

  it('serves the canonical final PDF to an assigned signer after signing', async () => {
    const finalFile = Buffer.from('%PDF-1.7 final signed document');
    const finalFileHash = new HashingService().hashBuffer(finalFile);
    signerFindUnique.mockResolvedValue({
      ...baseSigner,
      userId: ownerId,
      status: SignerStatus.SIGNED,
      contract: {
        code: 'HD-001',
        title: 'Service contract',
        status: ContractStatus.SIGNED,
        signingVersionId: versionId,
        signingVersion: {
          id: versionId,
          versionNumber: 1,
          fileHash: `0x${'a'.repeat(64)}`,
          filePublicId: 'KLTN/contracts/source',
        },
        finalArtifact: {
          fileHash: finalFileHash,
          filePublicId: 'KLTN/final-artifacts/final.pdf',
        },
      },
      appendix: null,
    });
    downloadDocument.mockResolvedValue(finalFile);

    const result = await service.getRegisteredSigningDocument(signerId, ownerId);

    expect(downloadDocument).toHaveBeenCalledWith('KLTN/final-artifacts/final.pdf');
    expect(result.fileName).toBe(`final-signed-${contractId}.pdf`);
    expect(signerUpdateMany).not.toHaveBeenCalled();
  });

  it('rejects a direct signature when the frozen document was not acknowledged', async () => {
    const signature = Buffer.from(
      'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mNk+A8AAQUBAScY42YAAAAASUVORK5CYII=',
      'base64',
    );
    const sourceDocumentHash = `0x${'a'.repeat(64)}`;
    signerFindUnique.mockResolvedValue({ userId: ownerId });
    uploadSignatureImage.mockResolvedValue({
      secure_url: 'https://res.cloudinary.com/demo/image/upload/signature.png',
      public_id: 'KLTN/signatures/unacknowledged',
    });
    transaction.mockImplementationOnce(async (callback: (client: unknown) => Promise<unknown>) =>
      callback({
        contractSigner: {
          findUnique: jest.fn().mockResolvedValue({
            ...baseSigner,
            userId: ownerId,
            documentViewedAt: null,
            viewedDocumentHash: null,
            contract: {
              status: ContractStatus.PENDING_SIGNATURE,
              signingVersionId: versionId,
              signingVersion: { fileHash: sourceDocumentHash },
            },
            appendix: null,
          }),
        },
      }),
    );

    await expect(
      service.signAsRegistered(
        signerId,
        ownerId,
        { consent: true },
        { buffer: signature } as Express.Multer.File,
        { ipAddress: '127.0.0.1', userAgent: 'Jest' },
      ),
    ).rejects.toMatchObject({
      response: expect.objectContaining({
        code: 'SIGNING_DOCUMENT_NOT_ACKNOWLEDGED',
      }),
    });
    expect(deleteSignatureImage).toHaveBeenCalledWith('KLTN/signatures/unacknowledged');
  });

  it('records a registered decline, ends the request and never generates a final PDF', async () => {
    const row = {
      ...baseSigner,
      userId: ownerId,
      contract: { status: ContractStatus.PARTIALLY_SIGNED, signingVersionId: versionId },
      appendix: null,
    };
    signerFindUnique.mockResolvedValueOnce(row).mockResolvedValueOnce({
      ...row,
      status: SignerStatus.DECLINED,
      declinedAt: new Date(),
      declineReason: 'Nội dung cần điều chỉnh',
    });
    const result = await service.declineAsRegistered(signerId, ownerId, 'Nội dung cần điều chỉnh');
    expect(result.status).toBe('DECLINED');
    expect(signerUpdateMany).toHaveBeenCalledWith(
      expect.objectContaining({
        data: expect.objectContaining({
          status: 'DECLINED',
          declinedAt: expect.any(Date),
          declineReason: 'Nội dung cần điều chỉnh',
        }),
      }),
    );
    expect(contractUpdateMany).toHaveBeenCalledWith(
      expect.objectContaining({ data: expect.objectContaining({ status: 'REJECTED' }) }),
    );
    expect(signerUpdateMany).toHaveBeenCalledWith(
      expect.objectContaining({
        where: expect.objectContaining({
          id: { not: signerId },
          status: { in: ['PENDING', 'OTP_VERIFIED', 'EXPIRED'] },
        }),
        data: expect.objectContaining({ status: 'CANCELLED' }),
      }),
    );
    expect(ensureForTarget).not.toHaveBeenCalled();
  });

  it('does not let the owner decline on behalf of a different assigned signer', async () => {
    signerFindUnique.mockResolvedValue({ ...baseSigner, userId: 'another-user' });
    await expect(
      service.declineAsRegistered(signerId, ownerId, 'Nội dung cần điều chỉnh'),
    ).rejects.toBeInstanceOf(ForbiddenException);
    expect(signerUpdateMany).not.toHaveBeenCalled();
  });

  it('does not allow declining an existing signature', async () => {
    signerFindUnique.mockResolvedValue({
      ...baseSigner,
      userId: ownerId,
      status: SignerStatus.SIGNED,
      contract: { status: ContractStatus.PARTIALLY_SIGNED, signingVersionId: versionId },
      appendix: null,
    });
    await expect(
      service.declineAsRegistered(signerId, ownerId, 'Nội dung cần điều chỉnh'),
    ).rejects.toBeInstanceOf(ConflictException);
    expect(contractUpdateMany).not.toHaveBeenCalled();
  });

  it('requires a verified guest token for the exact signer and document', async () => {
    jest.mocked(jwtService.verifyAsync).mockResolvedValueOnce({
      sub: 'wrong-signer',
      signerId: 'wrong-signer',
      contractId,
      appendixId: null,
      tokenType: 'guest-signing',
      scope: 'document:sign',
    });
    await expect(
      service.declineAsGuest(signerId, 'guest-token', 'Nội dung cần điều chỉnh'),
    ).rejects.toMatchObject({ response: { code: 'GUEST_SIGNING_TOKEN_SCOPE_INVALID' } });
    expect(signerUpdateMany).not.toHaveBeenCalled();
  });

  it('records a guest decline only after OTP and cancels only the appendix request', async () => {
    jest.mocked(jwtService.verifyAsync).mockResolvedValueOnce({
      sub: signerId,
      signerId,
      contractId,
      appendixId,
      tokenType: 'guest-signing',
      scope: 'document:sign',
    });
    const row = {
      ...baseSigner,
      appendixId,
      status: SignerStatus.OTP_VERIFIED,
      contract: { status: ContractStatus.SIGNED, signingVersionId: versionId },
      appendix: { status: AppendixStatus.PENDING_SIGNATURE },
    };
    signerFindUnique
      .mockResolvedValueOnce(row)
      .mockResolvedValueOnce({ ...row, status: SignerStatus.DECLINED });
    await service.declineAsGuest(signerId, 'guest-token', 'Nội dung cần điều chỉnh');
    expect(appendixUpdateMany).toHaveBeenCalledWith(
      expect.objectContaining({ data: expect.objectContaining({ status: 'REJECTED' }) }),
    );
    expect(contractUpdateMany).not.toHaveBeenCalled();
  });

  it('does not restore a cancelled guest assignment when an OTP request finishes late', async () => {
    signerFindUnique.mockResolvedValue({
      ...baseSigner,
      invitationTokenHash: 'a'.repeat(64),
      invitationExpiresAt: new Date(Date.now() + 60_000),
      otpLastSentAt: null,
      contract: { status: ContractStatus.PENDING_SIGNATURE, signingVersionId: versionId },
      appendix: null,
    });
    signerUpdateMany.mockResolvedValueOnce({ count: 0 });
    await expect(
      service.requestGuestOtp({ invitationToken: 'x'.repeat(43) }),
    ).rejects.toMatchObject({ response: { code: 'SIGNING_STATE_CHANGED' } });
    expect(sendGuestOtp).not.toHaveBeenCalled();
  });

  it('blocks starting a contract request past its expiry date', async () => {
    contractFindFirst.mockResolvedValue({
      id: contractId,
      status: ContractStatus.DRAFT,
      expiryDate: new Date('2020-01-01'),
    });
    await expect(
      service.startContractSigning(contractId, ownerId, versionId),
    ).rejects.toMatchObject({ response: { code: 'DOCUMENT_EXPIRED' } });
    expect(contractUpdateMany).not.toHaveBeenCalled();
  });

  it('blocks appendix signing before the parent contract is fully signed', async () => {
    appendixFindFirst.mockResolvedValue({
      contractId,
      status: AppendixStatus.DRAFT,
      contract: { status: ContractStatus.DRAFT },
    });
    await expect(service.startAppendixSigning(appendixId, ownerId)).rejects.toMatchObject({
      response: { code: 'APPENDIX_PARENT_NOT_SIGNED' },
    });
    expect(appendixUpdateMany).not.toHaveBeenCalled();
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
      documentViewedAt: new Date(),
      viewedDocumentHash: sourceDocumentHash,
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
  describe('certificate-based (PAdES) documents', () => {
    const signature = Buffer.from(
      'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mNk+A8AAQUBAScY42YAAAAASUVORK5CYII=',
      'base64',
    );
    const sourceDocumentHash = `0x${'a'.repeat(64)}`;
    const lockDocument = jest.fn();
    const padesSign = jest.fn();
    const padesService = new SignersService(
      prisma,
      configService,
      jwtService,
      cloudinaryService,
      otpService,
      new HashingService(),
      finalArtifactsService,
      { lockDocument, sign: padesSign } as unknown as PadesSigningService,
    );
    const evidenceCreate = jest.fn();
    const txClient = () => ({
      contractSigner: {
        findUnique: jest.fn().mockResolvedValue({
          ...baseSigner,
          userId: ownerId,
          documentViewedAt: new Date(),
          viewedDocumentHash: sourceDocumentHash,
          contract: {
            status: ContractStatus.PENDING_SIGNATURE,
            signingVersionId: versionId,
            signingVersion: { fileHash: sourceDocumentHash },
          },
          appendix: null,
        }),
        updateMany: jest.fn().mockResolvedValue({ count: 1 }),
        count: jest.fn().mockResolvedValue(1),
        findUniqueOrThrow: jest.fn().mockResolvedValue({
          ...baseSigner,
          userId: ownerId,
          status: SignerStatus.SIGNED,
          signedAt: new Date(),
        }),
      },
      signingEvidence: { create: evidenceCreate },
      auditLog: { create: jest.fn() },
      contract: { update: jest.fn() },
    });

    beforeEach(() => {
      signerFindUnique.mockResolvedValue({
        userId: ownerId,
        contractId,
        appendixId: null,
        contract: { signatureFormat: SignatureFormat.PADES },
        appendix: null,
      });
      uploadSignatureImage.mockResolvedValue({
        secure_url: 'https://res.cloudinary.com/demo/image/upload/signature.png',
        public_id: 'KLTN/signatures/signer',
      });
    });

    const signNow = () =>
      padesService.signAsRegistered(
        signerId,
        ownerId,
        { consent: true },
        { buffer: signature } as Express.Multer.File,
        { ipAddress: '127.0.0.1', userAgent: 'Jest' },
      );

    it('signs inside a locked READ COMMITTED transaction and records certificate evidence', async () => {
      const client = txClient();
      transaction.mockImplementationOnce(async (callback: (c: unknown) => Promise<unknown>) =>
        callback(client),
      );
      padesSign.mockResolvedValue({
        revision: 1,
        signatureFieldName: `Signature_${signerId}`,
        certificateSerial: 'abc123',
        signingCredentialId: 'credential-1',
        padesLevel: 'B-B',
        timestampAt: null,
        signedRevisionHash: `0x${'b'.repeat(64)}`,
      });

      await signNow();

      expect(transaction).toHaveBeenCalledWith(
        expect.any(Function),
        expect.objectContaining({ isolationLevel: 'ReadCommitted' }),
      );
      expect(lockDocument).toHaveBeenCalledWith(client, { contractId, appendixId: null });
      expect(padesSign).toHaveBeenCalledWith(
        client,
        expect.objectContaining({
          signerId,
          signatureImage: signature,
          authorization: expect.objectContaining({
            method: SigningAuthorizationMethod.ACCOUNT_SESSION,
            userId: ownerId,
          }),
        }),
      );
      expect(evidenceCreate).toHaveBeenCalledWith({
        data: expect.objectContaining({
          certificateSerial: 'abc123',
          padesLevel: 'B-B',
          signatureFieldName: `Signature_${signerId}`,
          signedRevisionHash: `0x${'b'.repeat(64)}`,
        }),
      });
    });

    it('records nothing and removes uploaded revisions when certificate signing fails', async () => {
      const client = txClient();
      transaction.mockImplementationOnce(async (callback: (c: unknown) => Promise<unknown>) =>
        callback(client),
      );
      padesSign.mockImplementation(async (_tx: unknown, request: { uploads: string[] }) => {
        request.uploads.push('KLTN/final-artifacts/rev-0.pdf');
        throw new Error('signing failed');
      });

      await expect(signNow()).rejects.toThrow('signing failed');
      expect(client.contractSigner.updateMany).not.toHaveBeenCalled();
      expect(evidenceCreate).not.toHaveBeenCalled();
      expect(deleteDocument).toHaveBeenCalledWith('KLTN/final-artifacts/rev-0.pdf');
      expect(deleteSignatureImage).toHaveBeenCalledWith('KLTN/signatures/signer');
    });
  });
});
