import { pdfSignaturesVerdict } from '../digital-signature/verify/pdf-signature-verification.service.js';
import {
  ConflictException,
  HttpException,
  HttpStatus,
  Injectable,
  NotFoundException,
  ServiceUnavailableException,
  UnauthorizedException,
} from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import { JwtService } from '@nestjs/jwt';
import { createHmac, randomInt, randomUUID, timingSafeEqual } from 'node:crypto';
import { VerificationService } from '../../blockchain/verification.service.js';
import { FinalArtifactVerificationResponseDto } from '../../blockchain/dto/final-artifact-verification-response.dto.js';
import { PrismaService } from '../../database/prisma.service.js';
import { Prisma } from '../../generated/prisma/client.js';
import { OtpService } from '../auth/otp.service.js';
import { RequestThrottleService } from '../auth/request-throttle.service.js';
import { HashingService } from '../hashing/hashing.service.js';
import { CloudinaryService } from '../users/cloudinary.service.js';

export const GUEST_DOCUMENT_ISSUER = 'contracthub-guest-document';
export const GUEST_DOCUMENT_AUDIENCE = 'final-document-receipt';
const SESSION_SECONDS = 600;
const EMAIL_COOLDOWN_MS = 15 * 60_000;
const signerSelect = { id: true, userId: true, email: true, fullName: true, status: true } as const;
const documentSelect = { id: true, code: true, title: true, status: true } as const;
const accessInclude = {
  signer: { select: { ...signerSelect, contractId: true, appendixId: true } },
  artifact: {
    include: { contract: { select: documentSelect }, appendix: { select: documentSelect } },
  },
} as const;
type Access = Prisma.GuestDocumentAccessGetPayload<{ include: typeof accessInclude }>;
interface AccessPayload {
  sub: string;
  artifactId: string;
  version: number;
  tokenType: 'guest-document';
  scope: 'final-document:read';
  exp?: number;
}

@Injectable()
export class GuestDocumentsService {
  private readonly secret: string;
  constructor(
    private readonly prisma: PrismaService,
    private readonly config: ConfigService,
    private readonly jwt: JwtService,
    private readonly mail: OtpService,
    private readonly throttle: RequestThrottleService,
    private readonly storage: CloudinaryService,
    private readonly hashing: HashingService,
    private readonly verification: VerificationService,
  ) {
    this.secret = createHmac('sha256', config.getOrThrow<string>('JWT_REFRESH_SECRET'))
      .update('guest-final-document:v1')
      .digest('hex');
  }

  /** Called within the notification event transaction: no emails/RPC/uploads here. */
  async queueForArtifact(tx: Prisma.TransactionClient, artifactId: string, ownerId?: string) {
    await tx.$queryRaw`SELECT id FROM final_signed_artifacts WHERE id = ${artifactId}::uuid FOR UPDATE`;
    const artifact = await tx.finalSignedArtifact.findUnique({
      where: { id: artifactId },
      include: {
        contract: { include: { signers: { where: { appendixId: null }, select: signerSelect } } },
        appendix: {
          include: { signers: { select: signerSelect }, contract: { select: { createdBy: true } } },
        },
      },
    });
    const document = artifact?.contract ?? artifact?.appendix;
    const creatorId = artifact?.contract?.createdBy ?? artifact?.appendix?.contract.createdBy;
    if (!artifact || !document || (ownerId && creatorId !== ownerId)) throw this.notFound();
    if (!document.signers.length || document.signers.some((s) => s.status !== 'SIGNED'))
      throw new ConflictException({
        code: 'FINAL_DOCUMENT_NOT_READY',
        message: 'The final document is not ready for delivery.',
      });
    const guests = [
      ...new Map(
        document.signers.filter((s) => !s.userId).map((s) => [s.email.toLowerCase(), s]),
      ).values(),
    ];
    let queuedCount = 0;
    for (const signer of guests) {
      const access = await tx.guestDocumentAccess.upsert({
        where: { artifactId_signerId: { artifactId, signerId: signer.id } },
        create: { artifactId, signerId: signer.id, recipientEmail: signer.email.toLowerCase() },
        update: {},
      });
      const now = new Date();
      const claimed = await tx.guestDocumentAccess.updateMany({
        where: {
          id: access.id,
          ...(ownerId
            ? {
                OR: [
                  { lastEmailQueuedAt: null },
                  { lastEmailQueuedAt: { lte: new Date(now.getTime() - EMAIL_COOLDOWN_MS) } },
                ],
              }
            : { lastEmailQueuedAt: null }),
        },
        data: { lastEmailQueuedAt: now },
      });
      if (!claimed.count) continue;
      await tx.notification.createMany({
        skipDuplicates: true,
        data: [
          {
            dedupeKey: ownerId
              ? `final-ready-resend:${access.id}:${randomUUID()}`
              : `final-ready:${access.id}`,
            type: 'GUEST_DOCUMENT_READY',
            recipientEmail: access.recipientEmail,
            contractId: artifact.contractId ?? artifact.appendix!.contractId,
            appendixId: artifact.appendixId,
            signerId: signer.id,
            title: `PDF ký cuối đã sẵn sàng — ${document.code}`,
            body: `${document.code} — ${document.title} đã có bản PDF ký cuối. Mở liên kết bên dưới và nhận OTP tại đúng email người ký để tải bản cuối, kiểm tra hash và xác minh blockchain. Đây không phải lời mời ký lại. PDF sẵn sàng không đồng nghĩa blockchain đã xác nhận; bạn vẫn tải được PDF khi chưa có anchor. Không chuyển tiếp OTP cho người khác.`,
            actionPath: `/guest-documents#delivery=${access.id}`,
          },
        ],
      });
      queuedCount++;
    }
    if (ownerId && queuedCount)
      await tx.auditLog.create({
        data: {
          entityType: artifact.appendixId ? 'APPENDIX' : 'CONTRACT',
          entityId: artifact.appendixId ?? artifact.contractId!,
          actorId: ownerId,
          actorType: 'USER',
          action: 'GUEST_FINAL_DOCUMENT_EMAIL_QUEUED',
          metadata: { artifactId, queuedCount },
        },
      });
    return { queuedCount, guestCount: guests.length, cooldownMinutes: 15 };
  }

  async queueByOwner(artifactId: string, ownerId: string) {
    try {
      return await this.prisma.$transaction(
        (tx) => this.queueForArtifact(tx, artifactId, ownerId),
        { isolationLevel: Prisma.TransactionIsolationLevel.Serializable },
      );
    } catch (error) {
      if (error instanceof Prisma.PrismaClientKnownRequestError && error.code === 'P2034')
        throw new ConflictException({
          code: 'GUEST_DOCUMENT_STATE_CHANGED',
          message: 'Delivery state changed. Retry shortly.',
        });
      throw error;
    }
  }

  async requestOtp(id: string, ip: string) {
    await this.limit('guest-document-otp-request-ip', ip, 10, 600);
    const now = new Date();
    const ttl = this.config.get<number>('OTP_TTL_SECONDS', 300);
    const cooldown = this.config.get<number>('OTP_RESEND_COOLDOWN_SECONDS', 60);
    const response = {
      expiresAt: new Date(now.getTime() + ttl * 1000).toISOString(),
      resendAvailableAt: new Date(now.getTime() + cooldown * 1000).toISOString(),
      message: 'If this receipt link is valid, an OTP was sent to its original signer email.',
    };
    const row = await this.prisma.guestDocumentAccess.findUnique({
      where: { id },
      include: accessInclude,
    });
    if (!row || !this.validScope(row)) return response;
    await this.limit('guest-document-otp-email', row.recipientEmail, 5, 3600);
    if (row.otpLastSentAt && row.otpLastSentAt.getTime() + cooldown * 1000 > now.getTime())
      throw this.rateLimited();
    const otp = randomInt(0, 1_000_000).toString().padStart(6, '0');
    const otpHash = this.otpHash(id, otp);
    const claimed = await this.prisma.guestDocumentAccess.updateMany({
      where: { id, accessVersion: row.accessVersion, otpLastSentAt: row.otpLastSentAt },
      data: {
        otpHash,
        otpExpiresAt: new Date(response.expiresAt),
        otpLastSentAt: now,
        otpAttemptCount: 0,
        accessVersion: { increment: 1 },
      },
    });
    if (!claimed.count) throw this.rateLimited();
    try {
      await this.mail.sendGuestDocumentOtp(row.recipientEmail, otp, new Date(response.expiresAt));
    } catch {
      await this.prisma.guestDocumentAccess.updateMany({
        where: { id, otpHash },
        data: { otpHash: null, otpExpiresAt: null },
      });
      throw new ServiceUnavailableException({
        code: 'GUEST_DOCUMENT_EMAIL_UNAVAILABLE',
        message: 'The receipt OTP could not be submitted. Please retry later.',
      });
    }
    return response;
  }

  async verifyOtp(id: string, otp: string, ip: string) {
    await this.limit('guest-document-otp-verify-ip', ip, 30, 600);
    const row = await this.prisma.guestDocumentAccess.findUnique({
      where: { id },
      include: accessInclude,
    });
    const now = new Date();
    const max = this.config.get<number>('OTP_MAX_ATTEMPTS', 5);
    if (
      !row ||
      !this.validScope(row) ||
      !row.otpHash ||
      row.otpHash.length !== 64 ||
      !row.otpExpiresAt ||
      row.otpExpiresAt <= now ||
      row.otpAttemptCount >= max
    )
      throw this.unauthorized();
    const where = {
      id,
      accessVersion: row.accessVersion,
      otpHash: row.otpHash,
      otpExpiresAt: { gt: now },
      otpAttemptCount: { lt: max },
    };
    if (!timingSafeEqual(Buffer.from(this.otpHash(id, otp)), Buffer.from(row.otpHash))) {
      await this.prisma.guestDocumentAccess.updateMany({
        where,
        data: { otpAttemptCount: { increment: 1 } },
      });
      throw this.unauthorized();
    }
    const consumed = await this.prisma.guestDocumentAccess.updateMany({
      where,
      data: { otpHash: null, otpExpiresAt: null },
    });
    if (consumed.count !== 1) throw this.unauthorized();
    const accessToken = await this.jwt.signAsync<AccessPayload>(
      {
        sub: id,
        artifactId: row.artifactId,
        version: row.accessVersion,
        tokenType: 'guest-document',
        scope: 'final-document:read',
      },
      {
        secret: this.secret,
        algorithm: 'HS256',
        issuer: GUEST_DOCUMENT_ISSUER,
        audience: GUEST_DOCUMENT_AUDIENCE,
        expiresIn: SESSION_SECONDS,
      },
    );
    const payload = this.jwt.decode<AccessPayload>(accessToken);
    return { accessToken, expiresAt: new Date(payload.exp! * 1000).toISOString() };
  }

  async authorize(id: string, authorization?: string): Promise<Access> {
    let payload: AccessPayload;
    try {
      if (!authorization?.startsWith('Bearer ')) throw new Error();
      payload = await this.jwt.verifyAsync<AccessPayload>(authorization.slice(7), {
        secret: this.secret,
        algorithms: ['HS256'],
        issuer: GUEST_DOCUMENT_ISSUER,
        audience: GUEST_DOCUMENT_AUDIENCE,
      });
    } catch {
      throw this.unauthorized();
    }
    if (
      payload.sub !== id ||
      payload.tokenType !== 'guest-document' ||
      payload.scope !== 'final-document:read'
    )
      throw this.unauthorized();
    const row = await this.prisma.guestDocumentAccess.findUnique({
      where: { id },
      include: accessInclude,
    });
    if (
      !row ||
      row.artifactId !== payload.artifactId ||
      row.accessVersion !== payload.version ||
      !this.validScope(row)
    )
      throw this.unauthorized();
    return row;
  }

  metadata(row: Access) {
    const document = row.artifact.contract ?? row.artifact.appendix!;
    return {
      artifactId: row.artifactId,
      documentCode: document.code,
      title: document.title,
      documentType: row.artifact.appendixId ? 'APPENDIX' : 'CONTRACT',
      generatedAt: row.artifact.generatedAt.toISOString(),
      fileHash: row.artifact.fileHash,
    };
  }

  async download(row: Access): Promise<Buffer> {
    let bytes: Buffer;
    try {
      bytes = await this.storage.downloadFinalArtifact(row.artifact.filePublicId);
    } catch {
      throw new ServiceUnavailableException({
        code: 'GUEST_DOCUMENT_DOWNLOAD_UNAVAILABLE',
        message: 'The final PDF is temporarily unavailable.',
      });
    }
    this.hashing.assertFinalPdf(bytes);
    if (this.hashing.hashBuffer(bytes) !== row.artifact.fileHash)
      throw new ConflictException({
        code: 'FINAL_DOCUMENT_HASH_MISMATCH',
        message: 'Stored final PDF bytes do not match their canonical hash. No file was delivered.',
      });
    return bytes;
  }

  async verify(row: Access, bytes?: Buffer): Promise<FinalArtifactVerificationResponseDto> {
    if (bytes) this.hashing.assertFinalPdf(bytes);
    const pdfSignatures = bytes
      ? ((await this.verification.inspectPdfSignatures?.(bytes)) ?? null)
      : null;
    const pdfSignaturesValid = pdfSignaturesVerdict(pdfSignatures);
    const result = await this.verification.verifyAnchorIntegrity(
      { finalArtifactId: row.artifactId },
      row.artifact.fileHash,
      bytes ? this.hashing.hashBuffer(bytes) : null,
      'The final PDF has not been anchored yet.',
      'FINAL_ARTIFACT_ANCHOR_NOT_FOUND',
    );
    return {
      ...result,
      verified: result.verified && pdfSignaturesValid !== false,
      finalArtifactId: row.artifactId,
      documentId: row.artifact.appendixId ?? row.artifact.contractId!,
      targetType: row.artifact.appendixId ? 'APPENDIX' : 'CONTRACT',
      checks: {
        uploadedFileMatchesArtifact: result.checks.uploadedFileMatchesStoredHash,
        fileHashMatchesAnchor: result.checks.fileHashMatchesAnchor,
        merkleProofValid: result.checks.merkleProofValid,
        transactionConfirmed: result.checks.transactionConfirmed,
        onChainRootMatches: result.checks.onChainRootMatches,
        executorTrusted: result.checks.executorTrusted,
        pdfSignaturesValid,
      },
      pdfSignatures,
    };
  }

  private validScope(row: Access) {
    return (
      row.signer.status === 'SIGNED' &&
      row.signer.email.toLowerCase() === row.recipientEmail &&
      (row.artifact.contractId
        ? row.signer.contractId === row.artifact.contractId && row.signer.appendixId === null
        : row.signer.appendixId === row.artifact.appendixId)
    );
  }
  private otpHash(id: string, otp: string) {
    return createHmac('sha256', this.secret).update(`otp:${id}:${otp}`).digest('hex');
  }
  private async limit(scope: string, identity: string, count: number, seconds: number) {
    if (!(await this.throttle.allow(scope, identity, count, seconds))) throw this.rateLimited();
  }
  private rateLimited() {
    return new HttpException(
      {
        code: 'GUEST_DOCUMENT_RATE_LIMITED',
        message: 'Too many receipt requests. Wait before retrying.',
      },
      HttpStatus.TOO_MANY_REQUESTS,
    );
  }
  private unauthorized() {
    return new UnauthorizedException({
      code: 'GUEST_DOCUMENT_AUTH_INVALID',
      message: 'The receipt OTP or access session is invalid, expired or already used.',
    });
  }
  private notFound() {
    return new NotFoundException({
      code: 'GUEST_DOCUMENT_NOT_FOUND',
      message: 'An owned final PDF was not found.',
    });
  }
}
