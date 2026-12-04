import { createHash, randomBytes } from 'node:crypto';
import type { PdfSignatureVerificationDto } from '../digital-signature/dto/pdf-signature-verification.dto.js';
import {
  PdfSignatureVerificationService,
  pdfSignaturesVerdict,
} from '../digital-signature/verify/pdf-signature-verification.service.js';
import {
  ConflictException,
  Injectable,
  NotFoundException,
  PayloadTooLargeException,
} from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import {
  VerificationService,
  type AnchorTargetWhere,
} from '../../blockchain/verification.service.js';
import { PrismaService } from '../../database/prisma.service.js';
import type { Prisma, PublicVerification } from '../../generated/prisma/client.js';
import { AnchorStatus } from '../../generated/prisma/enums.js';
import { HashingService } from '../hashing/hashing.service.js';
import { IssuePublicVerificationResponseDto } from './dto/issue-public-verification-response.dto.js';
import { PublicVerificationResponseDto } from './dto/public-verification-response.dto.js';
import { QrTarget, QrPublicationResponseDto } from './dto/qr-publication.dto.js';

const PUBLIC_CODE_PATTERN = /^[A-Za-z0-9_-]{43}$/;

interface PublishedTarget {
  targetType: 'CONTRACT_VERSION' | 'APPENDIX' | 'FINAL_ARTIFACT';
  anchorTarget: AnchorTargetWhere;
  contractCode: string;
  documentCode: string;
  title: string;
  versionNumber: number | null;
  fileHash: string;
}

@Injectable()
export class QrService {
  constructor(
    private readonly prisma: PrismaService,
    private readonly verificationService: VerificationService,
    private readonly hashingService: HashingService,
    private readonly configService: ConfigService,
    private readonly pdfSignatureVerification?: PdfSignatureVerificationService,
  ) {}

  async issueContractVersionCode(
    contractVersionId: string,
    ownerId: string,
  ): Promise<IssuePublicVerificationResponseDto> {
    return this.issueCode(QrTarget.CONTRACT_VERSION, contractVersionId, ownerId);
  }

  async issueAppendixCode(
    appendixId: string,
    ownerId: string,
  ): Promise<IssuePublicVerificationResponseDto> {
    return this.issueCode(QrTarget.APPENDIX, appendixId, ownerId);
  }

  async issueFinalArtifactCode(
    finalArtifactId: string,
    ownerId: string,
  ): Promise<IssuePublicVerificationResponseDto> {
    return this.issueCode(QrTarget.FINAL_ARTIFACT, finalArtifactId, ownerId);
  }

  async getPublication(
    target: QrTarget,
    id: string,
    ownerId: string,
  ): Promise<QrPublicationResponseDto> {
    await this.assertOwnedTarget(this.prisma, target, id, ownerId);
    const record = await this.prisma.publicVerification.findUnique({
      where: this.targetWhere(target, id),
    });
    return this.toPublication(target, record);
  }

  async rotateCode(target: QrTarget, id: string, ownerId: string, expectedRevision: number) {
    return this.changePublication(target, id, ownerId, 'ROTATE', expectedRevision);
  }

  async revokeCode(target: QrTarget, id: string, ownerId: string, expectedRevision: number) {
    return this.changePublication(target, id, ownerId, 'REVOKE', expectedRevision);
  }

  private async issueCode(
    target: QrTarget,
    id: string,
    ownerId: string,
  ): Promise<IssuePublicVerificationResponseDto> {
    const result = await this.changePublication(target, id, ownerId, 'ISSUE');
    return {
      targetType: result.targetType,
      verificationCode: result.verificationCode!,
      verificationPath: result.verificationPath!,
      issuedAt: result.issuedAt!,
      revision: result.revision!,
    };
  }

  private async changePublication(
    target: QrTarget,
    id: string,
    ownerId: string,
    action: 'ISSUE' | 'ROTATE' | 'REVOKE',
    expectedRevision?: number,
  ): Promise<QrPublicationResponseDto> {
    return this.prisma.$transaction(async (tx) => {
      // Serialize across API instances, including the first publication (no row yet).
      if (target === QrTarget.CONTRACT_VERSION)
        await tx.$queryRaw`SELECT id FROM contract_versions WHERE id = ${id}::uuid FOR UPDATE`;
      else if (target === QrTarget.APPENDIX)
        await tx.$queryRaw`SELECT id FROM appendices WHERE id = ${id}::uuid FOR UPDATE`;
      else
        await tx.$queryRaw`SELECT id FROM final_signed_artifacts WHERE id = ${id}::uuid FOR UPDATE`;
      await this.assertOwnedTarget(tx, target, id, ownerId);
      const where = this.targetWhere(target, id);
      const existing = await tx.publicVerification.findUnique({ where });
      if (action === 'ISSUE' && existing?.revokedAt) {
        throw new ConflictException({
          code: 'PUBLICATION_REVOKED',
          message: 'This publication was revoked. Explicitly issue a new code to publish it again.',
        });
      }
      if (action === 'ISSUE' && existing?.publicCode) return this.toPublication(target, existing);
      if (action !== 'ISSUE' && (!existing || existing.revision !== expectedRevision)) {
        throw new ConflictException({
          code: 'PUBLICATION_STATE_CHANGED',
          message: 'The publication changed. Reload it before confirming this action.',
        });
      }
      if (action === 'REVOKE' && existing!.revokedAt) return this.toPublication(target, existing);
      if (!existing || action === 'ROTATE')
        await this.assertOwnedTarget(tx, target, id, ownerId, true);

      const now = new Date();
      const code = action === 'REVOKE' ? null : this.createCode();
      const record = existing
        ? await tx.publicVerification.update({
            where,
            data:
              action === 'REVOKE'
                ? { revokedAt: now, revision: { increment: 1 } }
                : {
                    publicCode: code!,
                    issuedAt: now,
                    revokedAt: null,
                    revision: { increment: 1 },
                    // Legacy links cannot be reconstructed from a hash. Preserve that alias
                    // during explicit upgrade; rotation intentionally invalidates both links.
                    ...(action === 'ROTATE' ? { codeHash: this.hashCode(code!) } : {}),
                  },
          })
        : await tx.publicVerification.create({
            data: {
              ...where,
              codeHash: this.hashCode(code!),
              publicCode: code!,
              issuedAt: now,
              createdBy: ownerId,
            },
          });
      await tx.auditLog.create({
        data: {
          entityType: 'PUBLIC_VERIFICATION',
          entityId: record.id,
          action:
            action === 'REVOKE'
              ? 'QR_REVOKED'
              : action === 'ROTATE'
                ? 'QR_ROTATED'
                : existing
                  ? 'QR_LEGACY_UPGRADED'
                  : 'QR_ISSUED',
          actorId: ownerId,
          actorType: 'USER',
          metadata: { targetType: target, targetId: id, revision: record.revision },
        },
      });
      return this.toPublication(target, record);
    });
  }

  private targetWhere(target: QrTarget, id: string) {
    if (target === QrTarget.CONTRACT_VERSION) return { contractVersionId: id };
    if (target === QrTarget.APPENDIX) return { appendixId: id };
    return { finalArtifactId: id };
  }

  private async assertOwnedTarget(
    db: Prisma.TransactionClient,
    target: QrTarget,
    id: string,
    ownerId: string,
    publishing = false,
  ) {
    const anchored = publishing
      ? { anchorItems: { some: { batch: { status: AnchorStatus.CONFIRMED } } } }
      : {};
    const document =
      target === QrTarget.CONTRACT_VERSION
        ? await db.contractVersion.findFirst({
            where: {
              id,
              contract: { createdBy: ownerId, ...(publishing ? { signingVersionId: id } : {}) },
              ...anchored,
            },
            select: { id: true },
          })
        : target === QrTarget.APPENDIX
          ? await db.appendix.findFirst({
              where: { id, contract: { createdBy: ownerId }, ...anchored },
              select: { id: true },
            })
          : await db.finalSignedArtifact.findFirst({
              where: {
                id,
                OR: [
                  { contract: { createdBy: ownerId } },
                  { appendix: { contract: { createdBy: ownerId } } },
                ],
                ...anchored,
              },
              select: { id: true },
            });
    if (!document) throw this.publicationTargetNotFound();
  }

  private toPublication(
    target: QrTarget,
    record: PublicVerification | null,
  ): QrPublicationResponseDto {
    const active = record !== null && !record.revokedAt;
    const code = active ? record.publicCode : null;
    const apiPrefix = this.configService
      .get<string>('API_PREFIX', 'api/v1')
      .replace(/^\/+|\/+$/g, '');
    return {
      targetType:
        target === QrTarget.CONTRACT_VERSION
          ? 'CONTRACT_VERSION'
          : target === QrTarget.APPENDIX
            ? 'APPENDIX'
            : 'FINAL_ARTIFACT',
      status: !record ? 'NOT_ISSUED' : active ? 'ACTIVE' : 'REVOKED',
      revision: record?.revision ?? null,
      issuedAt: record?.issuedAt.toISOString() ?? null,
      revokedAt: record?.revokedAt?.toISOString() ?? null,
      verificationCode: code,
      verificationPath: code ? `/${apiPrefix}/public/verification/${code}` : null,
      legacyLinkActive: Boolean(active && (!code || this.hashCode(code) !== record.codeHash)),
    };
  }

  async verifyCode(code: string): Promise<PublicVerificationResponseDto> {
    return this.verifyPublishedTarget(await this.findPublishedTarget(code), null);
  }

  async verifyCodeFile(code: string, fileBuffer: Buffer): Promise<PublicVerificationResponseDto> {
    this.hashingService.assertSupportedDocument(fileBuffer);
    const target = await this.findPublishedTarget(code);
    const isFinalPdf = target.targetType === 'FINAL_ARTIFACT';
    if (isFinalPdf) this.hashingService.assertFinalPdf(fileBuffer);
    const maxBytes = (isFinalPdf ? 50 : 20) * 1024 * 1024;
    if (fileBuffer.length > maxBytes) {
      throw new PayloadTooLargeException({
        message: `The uploaded file exceeds ${isFinalPdf ? 50 : 20} MiB.`,
        code: 'DOCUMENT_FILE_TOO_LARGE',
      });
    }
    const uploadedFileHash = this.hashingService.hashBuffer(fileBuffer);
    const pdfSignatures = isFinalPdf
      ? ((await this.pdfSignatureVerification?.verify(fileBuffer)) ?? null)
      : null;
    return this.verifyPublishedTarget(target, uploadedFileHash, pdfSignatures);
  }

  private async verifyPublishedTarget(
    target: PublishedTarget,
    uploadedFileHash: string | null,
    pdfSignatures: PdfSignatureVerificationDto | null = null,
  ): Promise<PublicVerificationResponseDto> {
    const result = await this.verificationService.verifyAnchorIntegrity(
      target.anchorTarget,
      target.fileHash,
      uploadedFileHash,
      'The published document no longer has a confirmed anchor.',
      'PUBLIC_VERIFICATION_ANCHOR_NOT_FOUND',
    );

    const pdfSignaturesValid = pdfSignaturesVerdict(pdfSignatures);
    return {
      verified: result.verified && pdfSignaturesValid !== false,
      blockchainStatus: result.blockchainStatus,
      chainId: result.chainId,
      configuredChainId: result.configuredChainId,
      contractAddress: result.contractAddress,
      targetType: target.targetType,
      contractCode: target.contractCode,
      documentCode: target.documentCode,
      title: target.title,
      versionNumber: target.versionNumber,
      fileHash: result.fileHash,
      uploadedFileHash: result.uploadedFileHash,
      merkleRoot: result.merkleRoot,
      txHash: result.txHash,
      chainBatchId: result.chainBatchId,
      chainTimestamp: result.chainTimestamp,
      executor: result.executor,
      checks: {
        uploadedFileMatchesDocument: result.checks.uploadedFileMatchesStoredHash,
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

  private async findPublishedTarget(code: string): Promise<PublishedTarget> {
    const normalizedCode = code.trim();
    if (!PUBLIC_CODE_PATTERN.test(normalizedCode)) {
      throw this.publicVerificationNotFound();
    }

    const publication = await this.prisma.publicVerification.findFirst({
      where: {
        revokedAt: null,
        OR: [{ publicCode: normalizedCode }, { codeHash: this.hashCode(normalizedCode) }],
      },
      select: {
        contractVersion: {
          select: {
            id: true,
            fileHash: true,
            versionNumber: true,
            contract: { select: { code: true, title: true } },
          },
        },
        appendix: {
          select: {
            id: true,
            code: true,
            title: true,
            fileHash: true,
            contract: { select: { code: true } },
          },
        },
        finalArtifact: {
          select: {
            id: true,
            fileHash: true,
            contract: {
              select: {
                code: true,
                title: true,
                signingVersion: { select: { versionNumber: true } },
              },
            },
            appendix: {
              select: {
                code: true,
                title: true,
                contract: { select: { code: true } },
              },
            },
          },
        },
      },
    });
    if (!publication) {
      throw this.publicVerificationNotFound();
    }

    if (publication.contractVersion) {
      const version = publication.contractVersion;
      return {
        targetType: 'CONTRACT_VERSION',
        anchorTarget: { contractVersionId: version.id },
        contractCode: version.contract.code,
        documentCode: version.contract.code,
        title: version.contract.title,
        versionNumber: version.versionNumber,
        fileHash: version.fileHash,
      };
    }

    if (publication.appendix) {
      const appendix = publication.appendix;
      return {
        targetType: 'APPENDIX',
        anchorTarget: { appendixId: appendix.id },
        contractCode: appendix.contract.code,
        documentCode: appendix.code,
        title: appendix.title,
        versionNumber: null,
        fileHash: appendix.fileHash,
      };
    }

    if (publication.finalArtifact) {
      const artifact = publication.finalArtifact;
      const document = artifact.contract ?? artifact.appendix;
      const contractCode = artifact.contract?.code ?? artifact.appendix?.contract.code;
      if (!document || !contractCode) throw this.publicVerificationNotFound();
      return {
        targetType: 'FINAL_ARTIFACT',
        anchorTarget: { finalArtifactId: artifact.id },
        contractCode,
        documentCode: document.code,
        title: document.title,
        versionNumber: artifact.contract?.signingVersion?.versionNumber ?? null,
        fileHash: artifact.fileHash,
      };
    }

    throw this.publicVerificationNotFound();
  }

  private createCode(): string {
    return randomBytes(32).toString('base64url');
  }

  private hashCode(code: string): string {
    return createHash('sha256').update(code, 'utf8').digest('hex');
  }

  private publicationTargetNotFound(): NotFoundException {
    return new NotFoundException({
      message: 'An owned document with a confirmed anchor was not found.',
      code: 'PUBLICATION_TARGET_NOT_FOUND',
    });
  }

  private publicVerificationNotFound(): NotFoundException {
    return new NotFoundException({
      message: 'Public verification code was not found.',
      code: 'PUBLIC_VERIFICATION_NOT_FOUND',
    });
  }
}
