import {
  ConflictException,
  ForbiddenException,
  HttpException,
  HttpStatus,
  Injectable,
  NotFoundException,
  ServiceUnavailableException,
  UnauthorizedException,
  UnsupportedMediaTypeException,
} from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import { JwtService, type JwtSignOptions } from '@nestjs/jwt';
import { createHash, createHmac, randomBytes, randomInt, timingSafeEqual } from 'node:crypto';
import { PrismaService } from '../../database/prisma.service.js';
import { Prisma } from '../../generated/prisma/client.js';
import {
  AppendixStatus,
  ContractStatus,
  SignerStatus,
  SigningAuthorizationMethod,
} from '../../generated/prisma/enums.js';
import type { CreateSignerDto } from './dto/create-signer.dto.js';
import { CloudinaryService } from '../users/cloudinary.service.js';
import { OtpService } from '../auth/otp.service.js';
import type {
  GuestSigningTokenResponseDto,
  OtpChallengeResponseDto,
  RequestGuestOtpDto,
  VerifyGuestOtpDto,
} from './dto/guest-otp.dto.js';
import type { GuestSignDocumentDto } from './dto/sign-document.dto.js';
import type { SignDocumentDto } from './dto/sign-document.dto.js';
import { FinalArtifactsService } from '../final-artifacts/final-artifacts.service.js';
import { HashingService } from '../hashing/hashing.service.js';
import {
  APPENDIX_MANAGEABLE_CONTRACT_STATUSES,
  canManageAppendicesForContract,
} from '../contracts/contract-appendix-policy.js';
import {
  CreateSignerResponseDto,
  type InvitationResponseDto,
  SigningAssignmentResponseDto,
  type SigningDocumentResponseDto,
  SignerResponseDto,
  type SignerRecord,
} from './dto/signer-response.dto.js';
import {
  GUEST_SIGNING_AUDIENCE,
  GUEST_SIGNING_ISSUER,
  type GuestSigningPayload,
} from './types/guest-signing-payload.type.js';

const signerSelect = {
  id: true,
  contractId: true,
  appendixId: true,
  userId: true,
  fullName: true,
  email: true,
  signerRole: true,
  status: true,
  signatureImageUrl: true,
  signedAt: true,
  createdAt: true,
  updatedAt: true,
} as const;

const signingDocumentRelationsSelect = {
  contract: {
    select: {
      code: true,
      title: true,
      status: true,
      signingVersionId: true,
      signingVersion: {
        select: {
          id: true,
          versionNumber: true,
          fileHash: true,
          filePublicId: true,
        },
      },
    },
  },
  appendix: {
    select: {
      id: true,
      code: true,
      title: true,
      status: true,
      fileHash: true,
      filePublicId: true,
    },
  },
} as const;

const signingAssignmentSelect = {
  ...signerSelect,
  ...signingDocumentRelationsSelect,
} as const;

const invitationSignerSelect = {
  ...signerSelect,
  invitationTokenHash: true,
  invitationExpiresAt: true,
  otpHash: true,
  otpExpiresAt: true,
  otpAttemptCount: true,
  otpLastSentAt: true,
  ...signingDocumentRelationsSelect,
} as const;

type SigningAssignmentRecord = Prisma.ContractSignerGetPayload<{
  select: typeof signingAssignmentSelect;
}>;

type InvitationSigner = Prisma.ContractSignerGetPayload<{
  select: typeof invitationSignerSelect;
}>;

export interface SigningRequestEvidence {
  ipAddress: string | null;
  userAgent: string | null;
}

interface CompletedSigningTarget {
  contractId?: string;
  appendixId?: string;
}

export interface SigningDocumentFile {
  buffer: Buffer;
  mimeType: 'application/pdf' | 'image/png' | 'image/jpeg';
  fileName: string;
}

@Injectable()
export class SignersService {
  private readonly otpHmacKey: Buffer;
  private readonly guestSigningSecret: Buffer;
  private readonly otpTtlSeconds: number;
  private readonly otpResendCooldownSeconds: number;
  private readonly otpMaxAttempts: number;
  private readonly invitationTtlHours: number;
  private readonly guestTokenExpiresIn: JwtSignOptions['expiresIn'];
  private readonly exposeOtpInResponse: boolean;

  constructor(
    private readonly prisma: PrismaService,
    private readonly configService: ConfigService,
    private readonly jwtService: JwtService,
    private readonly cloudinaryService: CloudinaryService,
    private readonly otpService: OtpService,
    private readonly hashingService: HashingService,
    private readonly finalArtifactsService: FinalArtifactsService,
  ) {
    const masterSecret = this.configService.getOrThrow<string>('JWT_REFRESH_SECRET');
    this.otpHmacKey = createHmac('sha256', masterSecret).update('guest-otp-hmac-v1').digest();
    this.guestSigningSecret = createHmac('sha256', masterSecret)
      .update('guest-signing-jwt-v1')
      .digest();
    this.otpTtlSeconds = this.configService.get<number>('OTP_TTL_SECONDS', 300);
    this.otpResendCooldownSeconds = this.configService.get<number>(
      'OTP_RESEND_COOLDOWN_SECONDS',
      60,
    );
    this.otpMaxAttempts = this.configService.get<number>('OTP_MAX_ATTEMPTS', 5);
    this.invitationTtlHours = this.configService.get<number>('SIGNING_INVITATION_TTL_HOURS', 72);
    this.guestTokenExpiresIn = this.configService.get<string>(
      'GUEST_SIGNING_TOKEN_EXPIRES_IN',
      '10m',
    ) as JwtSignOptions['expiresIn'];
    this.exposeOtpInResponse = this.configService.get<boolean>('OTP_EXPOSE_IN_RESPONSE', false);
  }

  async createForContract(
    contractId: string,
    ownerId: string,
    dto: CreateSignerDto,
  ): Promise<CreateSignerResponseDto> {
    const contract = await this.prisma.contract.findFirst({
      where: { id: contractId, createdBy: ownerId },
      select: { id: true, status: true },
    });
    if (!contract) this.throwContractNotFound();
    this.assertContractDraft(contract.status);
    return this.createSigner(contractId, null, ownerId, dto);
  }

  async createForAppendix(
    appendixId: string,
    ownerId: string,
    dto: CreateSignerDto,
  ): Promise<CreateSignerResponseDto> {
    const appendix = await this.prisma.appendix.findFirst({
      where: { id: appendixId, contract: { createdBy: ownerId } },
      select: {
        id: true,
        contractId: true,
        status: true,
        contract: { select: { status: true } },
      },
    });
    if (!appendix) this.throwAppendixNotFound();
    this.assertAppendixDraft(appendix.status);
    this.assertContractAllowsAppendixChanges(appendix.contract.status);
    return this.createSigner(appendix.contractId, appendix.id, ownerId, dto);
  }

  async listForContract(contractId: string, ownerId: string): Promise<SignerResponseDto[]> {
    await this.assertContractOwned(contractId, ownerId);
    const signers = await this.prisma.contractSigner.findMany({
      where: { contractId, appendixId: null },
      select: signerSelect,
      orderBy: { createdAt: 'asc' },
    });
    return signers.map((signer) => SignerResponseDto.fromRecord(signer));
  }

  async listForAppendix(appendixId: string, ownerId: string): Promise<SignerResponseDto[]> {
    await this.assertAppendixOwned(appendixId, ownerId);
    const signers = await this.prisma.contractSigner.findMany({
      where: { appendixId },
      select: signerSelect,
      orderBy: { createdAt: 'asc' },
    });
    return signers.map((signer) => SignerResponseDto.fromRecord(signer));
  }

  async listMine(userId: string): Promise<SigningAssignmentResponseDto[]> {
    const signers = await this.prisma.contractSigner.findMany({
      where: { userId },
      select: signingAssignmentSelect,
      orderBy: { createdAt: 'desc' },
    });
    return signers.map((signer) =>
      SigningAssignmentResponseDto.fromAssignment(
        signer,
        this.toSigningDocument(signer),
        signer.status === SignerStatus.PENDING && this.isSigningOpen(signer),
      ),
    );
  }

  async getRegisteredSigningDocument(
    signerId: string,
    userId: string,
  ): Promise<SigningDocumentFile> {
    const signer = await this.prisma.contractSigner.findUnique({
      where: { id: signerId },
      select: signingAssignmentSelect,
    });
    if (!signer) this.throwSignerNotFound();
    if (!signer.userId || signer.userId !== userId) {
      throw new ForbiddenException({
        message: 'This signer row is not assigned to the current account.',
        code: 'SIGNER_NOT_AUTHORIZED',
      });
    }
    if (signer.status !== SignerStatus.PENDING) {
      throw new ConflictException({
        message: 'This signing assignment is no longer pending.',
        code: 'SIGNER_NOT_PENDING',
      });
    }
    this.assertSigningOpen(signer);
    return this.downloadSigningDocument(signer);
  }

  async getGuestSigningDocument(
    signerId: string,
    guestSigningToken: string,
  ): Promise<SigningDocumentFile> {
    const payload = await this.verifyGuestSigningToken(guestSigningToken);
    if (payload.signerId !== signerId || payload.sub !== signerId) {
      throw new UnauthorizedException({
        message: 'The guest signing token does not authorize this signer.',
        code: 'GUEST_SIGNING_TOKEN_SCOPE_INVALID',
      });
    }
    const signer = await this.prisma.contractSigner.findUnique({
      where: { id: signerId },
      select: signingAssignmentSelect,
    });
    if (!signer) this.throwSignerNotFound();
    if (
      signer.userId ||
      signer.contractId !== payload.contractId ||
      signer.appendixId !== payload.appendixId
    ) {
      throw new UnauthorizedException({
        message: 'The guest signing token scope is invalid.',
        code: 'GUEST_SIGNING_TOKEN_SCOPE_INVALID',
      });
    }
    if (signer.status !== SignerStatus.OTP_VERIFIED) {
      throw new ForbiddenException({
        message: 'OTP verification is required before viewing this document.',
        code: 'SIGNER_AUTHORIZATION_REQUIRED',
      });
    }
    this.assertSigningOpen(signer);
    return this.downloadSigningDocument(signer);
  }

  async renewInvitation(signerId: string, ownerId: string): Promise<InvitationResponseDto> {
    const signer = await this.findOwnedSigner(signerId, ownerId);
    if (signer.userId) {
      throw new ConflictException({
        message: 'Registered signers do not use guest invitations.',
        code: 'SIGNER_INVITATION_NOT_REQUIRED',
      });
    }
    if (signer.status === SignerStatus.SIGNED) {
      throw new ConflictException({
        message: 'A signed signer invitation cannot be renewed.',
        code: 'SIGNER_ALREADY_SIGNED',
      });
    }

    const invitation = this.createInvitation();
    await this.prisma.$transaction(async (transaction) => {
      await transaction.contractSigner.update({
        where: { id: signerId },
        data: {
          invitationTokenHash: invitation.hash,
          invitationExpiresAt: invitation.expiresAt,
          otpHash: null,
          otpExpiresAt: null,
          otpVerifiedAt: null,
          otpAttemptCount: 0,
          otpLastSentAt: null,
          status: SignerStatus.PENDING,
        },
      });
      await transaction.auditLog.create({
        data: {
          entityType: signer.appendixId ? 'APPENDIX_SIGNER' : 'CONTRACT_SIGNER',
          entityId: signerId,
          action: 'SIGNER_INVITATION_RENEWED',
          actorId: ownerId,
          actorType: 'USER',
          metadata: {
            contractId: signer.contractId,
            appendixId: signer.appendixId,
            invitationExpiresAt: invitation.expiresAt.toISOString(),
          },
        },
      });
    });
    await this.otpService.sendGuestInvitation(
      signer.email,
      signer.fullName,
      invitation.token,
      invitation.expiresAt,
    );
    return {
      invitationToken: invitation.token,
      invitationExpiresAt: invitation.expiresAt,
    };
  }

  async remove(signerId: string, ownerId: string): Promise<void> {
    const signer = await this.findOwnedSigner(signerId, ownerId);
    if (signer.status !== SignerStatus.PENDING) {
      throw new ConflictException({
        message: 'Only pending signers can be removed.',
        code: 'SIGNER_NOT_REMOVABLE',
      });
    }
    if (signer.appendixId) {
      this.assertAppendixDraft(signer.appendix?.status);
      this.assertContractAllowsAppendixChanges(signer.contract.status);
    } else {
      this.assertContractDraft(signer.contract.status);
    }
    await this.prisma.$transaction(async (transaction) => {
      await transaction.auditLog.create({
        data: {
          entityType: signer.appendixId ? 'APPENDIX_SIGNER' : 'CONTRACT_SIGNER',
          entityId: signerId,
          action: 'SIGNER_REMOVED',
          actorId: ownerId,
          actorType: 'USER',
          metadata: {
            contractId: signer.contractId,
            appendixId: signer.appendixId,
            signerName: signer.fullName,
          },
        },
      });
      await transaction.contractSigner.delete({ where: { id: signerId } });
    });
  }

  async startContractSigning(
    contractId: string,
    ownerId: string,
    versionId: string,
  ): Promise<void> {
    await this.prisma.$transaction(
      async (transaction) => {
        const contract = await transaction.contract.findFirst({
          where: { id: contractId, createdBy: ownerId },
          select: {
            id: true,
            status: true,
            signingVersionId: true,
            _count: {
              select: { signers: { where: { appendixId: null } } },
            },
          },
        });
        if (!contract) this.throwContractNotFound();
        this.assertContractDraft(contract.status);
        const version = await transaction.contractVersion.findFirst({
          where: { id: versionId, contractId: contract.id },
          select: { id: true },
        });
        if (!version) this.throwContractVersionNotFound();
        if (contract._count.signers === 0) {
          throw new ConflictException({
            message: 'Add at least one signer before requesting signatures.',
            code: 'SIGNER_REQUIRED',
          });
        }
        const result = await transaction.contract.updateMany({
          where: {
            id: contractId,
            createdBy: ownerId,
            status: ContractStatus.DRAFT,
            signingVersionId: null,
          },
          data: {
            status: ContractStatus.PENDING_SIGNATURE,
            signingVersionId: version.id,
          },
        });
        if (result.count !== 1) this.throwSigningStateChanged();
        await transaction.auditLog.create({
          data: {
            entityType: 'CONTRACT',
            entityId: contractId,
            action: 'CONTRACT_SIGNING_STARTED',
            actorId: ownerId,
            actorType: 'USER',
            metadata: {
              contractId,
              signingVersionId: version.id,
              signerCount: contract._count.signers,
            },
          },
        });
      },
      { isolationLevel: Prisma.TransactionIsolationLevel.Serializable },
    );
  }

  async startAppendixSigning(appendixId: string, ownerId: string): Promise<void> {
    await this.prisma.$transaction(
      async (transaction) => {
        const appendix = await transaction.appendix.findFirst({
          where: { id: appendixId, contract: { createdBy: ownerId } },
          select: {
            contractId: true,
            status: true,
            contract: { select: { status: true } },
            _count: { select: { signers: true } },
          },
        });
        if (!appendix) this.throwAppendixNotFound();
        this.assertAppendixDraft(appendix.status);
        this.assertContractAllowsAppendixChanges(appendix.contract.status);
        if (appendix._count.signers === 0) {
          throw new ConflictException({
            message: 'Add at least one signer before requesting signatures.',
            code: 'SIGNER_REQUIRED',
          });
        }
        const result = await transaction.appendix.updateMany({
          where: {
            id: appendixId,
            status: AppendixStatus.DRAFT,
            contract: { status: { in: [...APPENDIX_MANAGEABLE_CONTRACT_STATUSES] } },
          },
          data: { status: AppendixStatus.PENDING_SIGNATURE },
        });
        if (result.count !== 1) this.throwSigningStateChanged();
        await transaction.auditLog.create({
          data: {
            entityType: 'APPENDIX',
            entityId: appendixId,
            action: 'APPENDIX_SIGNING_STARTED',
            actorId: ownerId,
            actorType: 'USER',
            metadata: {
              contractId: appendix.contractId,
              appendixId,
              signerCount: appendix._count.signers,
            },
          },
        });
      },
      { isolationLevel: Prisma.TransactionIsolationLevel.Serializable },
    );
  }

  async requestGuestOtp(dto: RequestGuestOtpDto): Promise<OtpChallengeResponseDto> {
    const signer = await this.findByInvitation(dto.invitationToken);
    this.assertGuestInvitationUsable(signer);
    const now = new Date();
    if (
      signer.otpLastSentAt &&
      now.getTime() - signer.otpLastSentAt.getTime() < this.otpResendCooldownSeconds * 1000
    ) {
      throw new HttpException(
        {
          message: 'Wait before requesting another OTP.',
          code: 'OTP_RESEND_TOO_SOON',
        },
        HttpStatus.TOO_MANY_REQUESTS,
      );
    }

    const otp = randomInt(0, 1_000_000).toString().padStart(6, '0');
    const expiresAt = new Date(now.getTime() + this.otpTtlSeconds * 1000);
    await this.prisma.contractSigner.update({
      where: { id: signer.id },
      data: {
        otpHash: this.hashOtp(signer.id, otp),
        otpExpiresAt: expiresAt,
        otpAttemptCount: 0,
        otpLastSentAt: now,
      },
    });
    await this.otpService.sendGuestOtp(signer.email, signer.fullName, otp, expiresAt);
    return {
      expiresAt,
      ...(this.exposeOtpInResponse ? { developmentOtp: otp } : {}),
    };
  }

  async verifyGuestOtp(dto: VerifyGuestOtpDto): Promise<GuestSigningTokenResponseDto> {
    const signer = await this.findByInvitation(dto.invitationToken);
    this.assertGuestInvitationUsable(signer);
    const now = new Date();
    if (!signer.otpHash || !signer.otpExpiresAt || signer.otpExpiresAt <= now) {
      throw new UnauthorizedException({
        message: 'OTP is missing or expired.',
        code: 'OTP_EXPIRED',
      });
    }
    if (signer.otpAttemptCount >= this.otpMaxAttempts) {
      throw new UnauthorizedException({
        message: 'The maximum number of OTP attempts was reached.',
        code: 'OTP_ATTEMPTS_EXCEEDED',
      });
    }

    const candidateHash = this.hashOtp(signer.id, dto.otp);
    const isValid = timingSafeEqual(
      Buffer.from(candidateHash, 'hex'),
      Buffer.from(signer.otpHash, 'hex'),
    );
    if (!isValid) {
      const nextAttemptCount = signer.otpAttemptCount + 1;
      await this.prisma.contractSigner.update({
        where: { id: signer.id },
        data: {
          otpAttemptCount: { increment: 1 },
          ...(nextAttemptCount >= this.otpMaxAttempts ? { otpExpiresAt: now } : {}),
        },
      });
      throw new UnauthorizedException({
        message: 'OTP is invalid.',
        code: nextAttemptCount >= this.otpMaxAttempts ? 'OTP_ATTEMPTS_EXCEEDED' : 'OTP_INVALID',
      });
    }

    const updated = await this.prisma.contractSigner.updateMany({
      where: {
        id: signer.id,
        status: SignerStatus.PENDING,
        otpHash: signer.otpHash,
        otpExpiresAt: { gt: now },
      },
      data: {
        status: SignerStatus.OTP_VERIFIED,
        otpVerifiedAt: now,
        otpHash: null,
        otpExpiresAt: null,
        invitationTokenHash: null,
        invitationExpiresAt: null,
      },
    });
    if (updated.count !== 1) {
      throw new UnauthorizedException({
        message: 'The OTP challenge has already been used.',
        code: 'OTP_ALREADY_USED',
      });
    }

    const guestSigningToken = await this.jwtService.signAsync<GuestSigningPayload>(
      {
        sub: signer.id,
        signerId: signer.id,
        contractId: signer.contractId,
        appendixId: signer.appendixId,
        tokenType: 'guest-signing',
        scope: 'document:sign',
      },
      {
        secret: this.guestSigningSecret,
        algorithm: 'HS256',
        expiresIn: this.guestTokenExpiresIn,
        issuer: GUEST_SIGNING_ISSUER,
        audience: GUEST_SIGNING_AUDIENCE,
      },
    );
    const payload = this.jwtService.decode<GuestSigningPayload>(guestSigningToken);
    return {
      guestSigningToken,
      expiresAt: new Date((payload.exp ?? 0) * 1000),
      signerId: signer.id,
      contractId: signer.contractId,
      appendixId: signer.appendixId,
      document: this.requireSigningDocument(signer),
    };
  }

  async signAsRegistered(
    signerId: string,
    userId: string,
    _dto: SignDocumentDto,
    file: Express.Multer.File,
    requestEvidence: SigningRequestEvidence,
  ): Promise<SignerResponseDto> {
    const signer = await this.prisma.contractSigner.findUnique({
      where: { id: signerId },
      select: { userId: true },
    });
    if (!signer) this.throwSignerNotFound();
    if (!signer.userId || signer.userId !== userId) {
      throw new ForbiddenException({
        message: 'This signer row is not assigned to the current account.',
        code: 'SIGNER_NOT_AUTHORIZED',
      });
    }
    this.assertSupportedSignature(file.buffer);
    const signatureImageHash = this.hashingService.hashBuffer(file.buffer);
    const uploaded = await this.cloudinaryService.uploadSignatureImage(file);
    let signed: {
      signer: SignerResponseDto;
      completedTarget: CompletedSigningTarget | null;
    };
    try {
      signed = await this.sign(
        signerId,
        SignerStatus.PENDING,
        uploaded.secure_url,
        uploaded.public_id,
        signatureImageHash,
        SigningAuthorizationMethod.ACCOUNT_SESSION,
        requestEvidence,
      );
    } catch (error) {
      await this.deleteUploadedSignature(uploaded.public_id);
      throw error;
    }
    await this.tryGenerateFinalArtifact(signed.completedTarget);
    return signed.signer;
  }

  async signAsGuest(
    signerId: string,
    dto: GuestSignDocumentDto,
    file: Express.Multer.File,
    requestEvidence: SigningRequestEvidence,
  ): Promise<SignerResponseDto> {
    const payload = await this.verifyGuestSigningToken(dto.guestSigningToken);
    if (payload.signerId !== signerId || payload.sub !== signerId) {
      throw new UnauthorizedException({
        message: 'The guest signing token does not authorize this signer.',
        code: 'GUEST_SIGNING_TOKEN_SCOPE_INVALID',
      });
    }
    const signer = await this.prisma.contractSigner.findUnique({
      where: { id: signerId },
      select: { userId: true, contractId: true, appendixId: true },
    });
    if (!signer) this.throwSignerNotFound();
    if (
      signer.userId ||
      signer.contractId !== payload.contractId ||
      signer.appendixId !== payload.appendixId
    ) {
      throw new UnauthorizedException({
        message: 'The guest signing token scope is invalid.',
        code: 'GUEST_SIGNING_TOKEN_SCOPE_INVALID',
      });
    }
    this.assertSupportedSignature(file.buffer);
    const signatureImageHash = this.hashingService.hashBuffer(file.buffer);
    const uploaded = await this.cloudinaryService.uploadSignatureImage(file);
    let signed: {
      signer: SignerResponseDto;
      completedTarget: CompletedSigningTarget | null;
    };
    try {
      signed = await this.sign(
        signerId,
        SignerStatus.OTP_VERIFIED,
        uploaded.secure_url,
        uploaded.public_id,
        signatureImageHash,
        SigningAuthorizationMethod.GUEST_OTP,
        requestEvidence,
      );
    } catch (error) {
      await this.deleteUploadedSignature(uploaded.public_id);
      throw error;
    }
    await this.tryGenerateFinalArtifact(signed.completedTarget);
    return signed.signer;
  }

  private async createSigner(
    contractId: string,
    appendixId: string | null,
    ownerId: string,
    dto: CreateSignerDto,
  ): Promise<CreateSignerResponseDto> {
    const email = dto.email.trim().toLowerCase();
    const user = await this.prisma.user.findUnique({
      where: { email },
      select: { id: true },
    });
    const invitation = user ? null : this.createInvitation();
    try {
      const signer = await this.prisma.$transaction(async (transaction) => {
        const created = await transaction.contractSigner.create({
          data: {
            contractId,
            appendixId,
            userId: user?.id,
            fullName: dto.fullName.trim(),
            email,
            ...(dto.signerRole ? { signerRole: dto.signerRole.trim() } : {}),
            ...(invitation
              ? {
                  invitationTokenHash: invitation.hash,
                  invitationExpiresAt: invitation.expiresAt,
                }
              : {}),
          },
          select: signerSelect,
        });
        await transaction.auditLog.create({
          data: {
            entityType: appendixId ? 'APPENDIX_SIGNER' : 'CONTRACT_SIGNER',
            entityId: created.id,
            action: 'SIGNER_ADDED',
            actorId: ownerId,
            actorType: 'USER',
            metadata: {
              contractId,
              appendixId,
              signerName: created.fullName,
              signerRole: created.signerRole,
              accountLinked: created.userId !== null,
            },
          },
        });
        return created;
      });
      if (invitation) {
        await this.otpService.sendGuestInvitation(
          signer.email,
          signer.fullName,
          invitation.token,
          invitation.expiresAt,
        );
      }
      return Object.assign(new CreateSignerResponseDto(), {
        signer: SignerResponseDto.fromRecord(signer),
        ...(invitation
          ? {
              invitationToken: invitation.token,
              invitationExpiresAt: invitation.expiresAt,
            }
          : {}),
      });
    } catch (error) {
      if (error instanceof Prisma.PrismaClientKnownRequestError && error.code === 'P2002') {
        throw new ConflictException({
          message: 'This email is already a signer for the selected document.',
          code: 'SIGNER_ALREADY_EXISTS',
        });
      }
      throw error;
    }
  }

  private async sign(
    signerId: string,
    expectedStatus: SignerStatus,
    signatureImageUrl: string,
    signaturePublicId: string,
    signatureImageHash: string,
    authorizationMethod: SigningAuthorizationMethod,
    requestEvidence: SigningRequestEvidence,
  ): Promise<{
    signer: SignerResponseDto;
    completedTarget: CompletedSigningTarget | null;
  }> {
    return this.prisma.$transaction(
      async (transaction) => {
        const signer = await transaction.contractSigner.findUnique({
          where: { id: signerId },
          select: {
            ...signerSelect,
            contract: {
              select: {
                status: true,
                signingVersionId: true,
                signingVersion: { select: { fileHash: true } },
              },
            },
            appendix: { select: { status: true, fileHash: true } },
          },
        });
        if (!signer) this.throwSignerNotFound();
        this.assertSigningOpen(signer);
        if (signer.status === SignerStatus.SIGNED) {
          throw new ConflictException({
            message: 'This signer has already signed.',
            code: 'SIGNER_ALREADY_SIGNED',
          });
        }
        if (signer.status !== expectedStatus) {
          throw new ForbiddenException({
            message: 'The signer has not completed the required authorization step.',
            code: 'SIGNER_AUTHORIZATION_REQUIRED',
          });
        }

        const now = new Date();
        const sourceDocumentHash = signer.appendixId
          ? signer.appendix?.fileHash
          : signer.contract.signingVersion?.fileHash;
        if (!sourceDocumentHash) {
          throw new ConflictException({
            message: 'The frozen signing document hash is unavailable.',
            code: 'SIGNING_DOCUMENT_HASH_UNAVAILABLE',
          });
        }
        const result = await transaction.contractSigner.updateMany({
          where: { id: signerId, status: expectedStatus },
          data: {
            status: SignerStatus.SIGNED,
            signatureImageUrl: signatureImageUrl.trim(),
            signedAt: now,
          },
        });
        if (result.count !== 1) this.throwSigningStateChanged();

        await transaction.signingEvidence.create({
          data: {
            signerId,
            contractId: signer.contractId,
            appendixId: signer.appendixId,
            sourceDocumentHash,
            signatureImageHash,
            signaturePublicId,
            authorizationMethod,
            consentedAt: now,
            ipAddress: requestEvidence.ipAddress?.slice(0, 64) ?? null,
            userAgent: requestEvidence.userAgent?.slice(0, 1000) ?? null,
          },
        });
        await transaction.auditLog.create({
          data: {
            entityType: signer.appendixId ? 'APPENDIX_SIGNER' : 'CONTRACT_SIGNER',
            entityId: signerId,
            action: 'SIGNER_SIGNED',
            actorId: signer.userId,
            actorType:
              authorizationMethod === SigningAuthorizationMethod.ACCOUNT_SESSION
                ? 'REGISTERED_USER'
                : 'GUEST',
            metadata: {
              contractId: signer.contractId,
              appendixId: signer.appendixId,
              sourceDocumentHash,
              signatureImageHash,
              authorizationMethod,
              consentedAt: now.toISOString(),
            },
          },
        });

        const remaining = await transaction.contractSigner.count({
          where: {
            contractId: signer.contractId,
            appendixId: signer.appendixId,
            status: { not: SignerStatus.SIGNED },
          },
        });
        if (signer.appendixId) {
          if (remaining === 0) {
            await transaction.appendix.update({
              where: { id: signer.appendixId },
              data: { status: AppendixStatus.SIGNED },
            });
          }
        } else {
          await transaction.contract.update({
            where: { id: signer.contractId },
            data: {
              status: remaining === 0 ? ContractStatus.SIGNED : ContractStatus.PARTIALLY_SIGNED,
            },
          });
        }

        const signed = await transaction.contractSigner.findUniqueOrThrow({
          where: { id: signerId },
          select: signerSelect,
        });
        return {
          signer: SignerResponseDto.fromRecord(signed),
          completedTarget:
            remaining === 0
              ? signer.appendixId
                ? { appendixId: signer.appendixId }
                : { contractId: signer.contractId }
              : null,
        };
      },
      { isolationLevel: Prisma.TransactionIsolationLevel.Serializable },
    );
  }

  private assertSupportedSignature(buffer: Buffer): void {
    const fileType = this.hashingService.detectDocumentType(buffer);
    if (fileType !== 'PNG' && fileType !== 'JPEG') {
      throw new UnsupportedMediaTypeException({
        message: 'Only PNG and JPEG signature image contents are supported.',
        code: 'SIGNATURE_FILE_TYPE_UNSUPPORTED',
      });
    }
  }

  private async tryGenerateFinalArtifact(target: CompletedSigningTarget | null): Promise<void> {
    if (!target) return;
    try {
      if (target.contractId) {
        await this.finalArtifactsService.ensureForTarget({
          contractId: target.contractId,
        });
      } else if (target.appendixId) {
        await this.finalArtifactsService.ensureForTarget({
          appendixId: target.appendixId,
        });
      }
    } catch (error) {
      const message = error instanceof Error ? error.message : 'Unknown finalization error.';
      console.warn(`Final signed artifact generation will require retry: ${message}`);
    }
  }

  private async deleteUploadedSignature(publicId: string): Promise<void> {
    try {
      await this.cloudinaryService.deleteSignatureImage(publicId);
    } catch {
      // Storage cleanup is best-effort and must not hide the signing error.
    }
  }

  private async findOwnedSigner(signerId: string, ownerId: string): Promise<InvitationSigner> {
    const signer = await this.prisma.contractSigner.findFirst({
      where: { id: signerId, contract: { createdBy: ownerId } },
      select: invitationSignerSelect,
    });
    if (!signer) this.throwSignerNotFound();
    return signer;
  }

  private async findByInvitation(invitationToken: string): Promise<InvitationSigner> {
    const signer = await this.prisma.contractSigner.findUnique({
      where: { invitationTokenHash: this.hashInvitation(invitationToken) },
      select: invitationSignerSelect,
    });
    if (!signer) {
      throw new UnauthorizedException({
        message: 'The invitation is invalid or has already been used.',
        code: 'SIGNING_INVITATION_INVALID',
      });
    }
    return signer;
  }

  private async verifyGuestSigningToken(token: string): Promise<GuestSigningPayload> {
    try {
      const payload = await this.jwtService.verifyAsync<GuestSigningPayload>(token, {
        secret: this.guestSigningSecret,
        algorithms: ['HS256'],
        issuer: GUEST_SIGNING_ISSUER,
        audience: GUEST_SIGNING_AUDIENCE,
      });
      if (payload.tokenType !== 'guest-signing' || payload.scope !== 'document:sign') {
        throw new Error('Invalid guest token type or scope');
      }
      return payload;
    } catch {
      throw new UnauthorizedException({
        message: 'The guest signing token is invalid or expired.',
        code: 'GUEST_SIGNING_TOKEN_INVALID',
      });
    }
  }

  private toSigningDocument(signer: SigningAssignmentRecord): SigningDocumentResponseDto | null {
    if (signer.appendixId) {
      if (!signer.appendix) return null;
      return {
        type: 'APPENDIX',
        id: signer.appendix.id,
        contractId: signer.contractId,
        contractCode: signer.contract.code,
        contractTitle: signer.contract.title,
        code: signer.appendix.code,
        title: signer.appendix.title,
        versionId: null,
        versionNumber: null,
        fileHash: signer.appendix.fileHash,
      };
    }

    const version = signer.contract.signingVersion;
    if (!version) return null;
    return {
      type: 'CONTRACT',
      id: signer.contractId,
      contractId: signer.contractId,
      contractCode: signer.contract.code,
      contractTitle: signer.contract.title,
      code: signer.contract.code,
      title: signer.contract.title,
      versionId: version.id,
      versionNumber: version.versionNumber,
      fileHash: version.fileHash,
    };
  }

  private requireSigningDocument(signer: SigningAssignmentRecord): SigningDocumentResponseDto {
    const document = this.toSigningDocument(signer);
    if (!document) {
      throw new ConflictException({
        message: 'The frozen signing document is unavailable.',
        code: 'SIGNING_DOCUMENT_UNAVAILABLE',
      });
    }
    return document;
  }

  private async downloadSigningDocument(
    signer: SigningAssignmentRecord,
  ): Promise<SigningDocumentFile> {
    const document = this.requireSigningDocument(signer);
    const publicId = signer.appendixId
      ? signer.appendix?.filePublicId
      : signer.contract.signingVersion?.filePublicId;
    if (!publicId) {
      throw new ConflictException({
        message: 'The stored signing document is unavailable.',
        code: 'SIGNING_DOCUMENT_FILE_UNAVAILABLE',
      });
    }

    const buffer = await this.cloudinaryService.downloadDocument(publicId);
    if (this.hashingService.hashBuffer(buffer) !== document.fileHash) {
      throw new ConflictException({
        message: 'The stored signing document does not match its frozen hash.',
        code: 'DOCUMENT_HASH_MISMATCH',
      });
    }

    const detectedType = this.hashingService.detectDocumentType(buffer);
    const media = {
      PDF: { mimeType: 'application/pdf', extension: 'pdf' },
      PNG: { mimeType: 'image/png', extension: 'png' },
      JPEG: { mimeType: 'image/jpeg', extension: 'jpg' },
    } as const;
    if (!detectedType) {
      throw new UnsupportedMediaTypeException({
        message: 'The stored signing document type is unsupported.',
        code: 'DOCUMENT_FILE_TYPE_UNSUPPORTED',
      });
    }

    return {
      buffer,
      mimeType: media[detectedType].mimeType,
      fileName: `signing-document-${document.id}.${media[detectedType].extension}`,
    };
  }

  private isSigningOpen(signer: {
    appendixId: string | null;
    contract: { status: ContractStatus; signingVersionId: string | null };
    appendix: { status: AppendixStatus } | null;
  }): boolean {
    if (signer.appendixId) {
      return signer.appendix?.status === AppendixStatus.PENDING_SIGNATURE;
    }
    return (
      (signer.contract.status === ContractStatus.PENDING_SIGNATURE ||
        signer.contract.status === ContractStatus.PARTIALLY_SIGNED) &&
      Boolean(signer.contract.signingVersionId)
    );
  }

  private assertGuestInvitationUsable(signer: InvitationSigner): void {
    if (signer.userId) {
      throw new UnauthorizedException({
        message: 'Registered signers must authenticate with their account.',
        code: 'SIGNING_INVITATION_INVALID',
      });
    }
    if (!signer.invitationExpiresAt || signer.invitationExpiresAt <= new Date()) {
      throw new UnauthorizedException({
        message: 'The signing invitation has expired.',
        code: 'SIGNING_INVITATION_EXPIRED',
      });
    }
    if (signer.status !== SignerStatus.PENDING) {
      throw new ConflictException({
        message: 'This signing invitation is no longer pending.',
        code: 'SIGNING_INVITATION_NOT_PENDING',
      });
    }
    this.assertSigningOpen(signer);
  }

  private assertSigningOpen(signer: {
    appendixId: string | null;
    contract: { status: ContractStatus; signingVersionId: string | null };
    appendix: { status: AppendixStatus } | null;
  }): void {
    if (!this.isSigningOpen(signer)) {
      if (signer.appendixId) {
        throw new ConflictException({
          message: 'Appendix signing is not open.',
          code: 'APPENDIX_SIGNING_NOT_OPEN',
        });
      }
      throw new ConflictException({
        message: 'Contract signing is not open.',
        code: 'CONTRACT_SIGNING_NOT_OPEN',
      });
    }
  }

  private createInvitation(): { token: string; hash: string; expiresAt: Date } {
    const token = randomBytes(32).toString('base64url');
    return {
      token,
      hash: this.hashInvitation(token),
      expiresAt: new Date(Date.now() + this.invitationTtlHours * 60 * 60 * 1000),
    };
  }

  private hashInvitation(token: string): string {
    return createHash('sha256').update(token).digest('hex');
  }

  private hashOtp(signerId: string, otp: string): string {
    return createHmac('sha256', this.otpHmacKey).update(`${signerId}:${otp}`).digest('hex');
  }

  private async assertContractOwned(contractId: string, ownerId: string): Promise<void> {
    const contract = await this.prisma.contract.findFirst({
      where: { id: contractId, createdBy: ownerId },
      select: { id: true },
    });
    if (!contract) this.throwContractNotFound();
  }

  private async assertAppendixOwned(appendixId: string, ownerId: string): Promise<void> {
    const appendix = await this.prisma.appendix.findFirst({
      where: { id: appendixId, contract: { createdBy: ownerId } },
      select: { id: true },
    });
    if (!appendix) this.throwAppendixNotFound();
  }

  private assertContractDraft(status: ContractStatus): void {
    if (status !== ContractStatus.DRAFT) {
      throw new ConflictException({
        message: 'Signers can only be changed while the contract is a draft.',
        code: 'CONTRACT_NOT_EDITABLE',
      });
    }
  }

  private assertAppendixDraft(status: AppendixStatus | undefined): void {
    if (status !== AppendixStatus.DRAFT) {
      throw new ConflictException({
        message: 'Signers can only be changed while the appendix is a draft.',
        code: 'APPENDIX_NOT_EDITABLE',
      });
    }
  }

  private assertContractAllowsAppendixChanges(status: ContractStatus): void {
    if (!canManageAppendicesForContract(status)) {
      throw new ConflictException({
        message:
          'Appendices cannot be created or changed while the contract is being signed, cancelled, or archived.',
        code: 'CONTRACT_APPENDICES_NOT_EDITABLE',
      });
    }
  }

  private throwContractNotFound(): never {
    throw new NotFoundException({
      message: 'Contract was not found.',
      code: 'CONTRACT_NOT_FOUND',
    });
  }

  private throwContractVersionNotFound(): never {
    throw new NotFoundException({
      message: 'Contract version was not found.',
      code: 'CONTRACT_VERSION_NOT_FOUND',
    });
  }

  private throwAppendixNotFound(): never {
    throw new NotFoundException({
      message: 'Appendix was not found.',
      code: 'APPENDIX_NOT_FOUND',
    });
  }

  private throwSignerNotFound(): never {
    throw new NotFoundException({
      message: 'Signer was not found.',
      code: 'SIGNER_NOT_FOUND',
    });
  }

  private throwSigningStateChanged(): never {
    throw new ConflictException({
      message: 'The signing state changed concurrently. Please retry.',
      code: 'SIGNING_STATE_CHANGED',
    });
  }
}
