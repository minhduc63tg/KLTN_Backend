import { createHash, randomBytes } from 'node:crypto';
import { Injectable, NotFoundException, PayloadTooLargeException } from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import {
  VerificationService,
  type AnchorTargetWhere,
} from '../../blockchain/verification.service.js';
import { PrismaService } from '../../database/prisma.service.js';
import { AnchorStatus } from '../../generated/prisma/enums.js';
import { HashingService } from '../hashing/hashing.service.js';
import { IssuePublicVerificationResponseDto } from './dto/issue-public-verification-response.dto.js';
import { PublicVerificationResponseDto } from './dto/public-verification-response.dto.js';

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
  ) {}

  async issueContractVersionCode(
    contractVersionId: string,
    ownerId: string,
  ): Promise<IssuePublicVerificationResponseDto> {
    const version = await this.prisma.contractVersion.findFirst({
      where: {
        id: contractVersionId,
        contract: { createdBy: ownerId, signingVersionId: contractVersionId },
        anchorItems: { some: { batch: { status: AnchorStatus.CONFIRMED } } },
      },
      select: { id: true },
    });
    if (!version) {
      throw this.publicationTargetNotFound();
    }

    const code = this.createCode();
    const codeHash = this.hashCode(code);
    const record = await this.prisma.publicVerification.upsert({
      where: { contractVersionId: version.id },
      update: { codeHash, createdBy: ownerId },
      create: { codeHash, contractVersionId: version.id, createdBy: ownerId },
      select: { updatedAt: true },
    });

    return this.toIssueResponse('CONTRACT_VERSION', code, record.updatedAt);
  }

  async issueAppendixCode(
    appendixId: string,
    ownerId: string,
  ): Promise<IssuePublicVerificationResponseDto> {
    const appendix = await this.prisma.appendix.findFirst({
      where: {
        id: appendixId,
        contract: { createdBy: ownerId },
        anchorItems: { some: { batch: { status: AnchorStatus.CONFIRMED } } },
      },
      select: { id: true },
    });
    if (!appendix) {
      throw this.publicationTargetNotFound();
    }

    const code = this.createCode();
    const codeHash = this.hashCode(code);
    const record = await this.prisma.publicVerification.upsert({
      where: { appendixId: appendix.id },
      update: { codeHash, createdBy: ownerId },
      create: { codeHash, appendixId: appendix.id, createdBy: ownerId },
      select: { updatedAt: true },
    });

    return this.toIssueResponse('APPENDIX', code, record.updatedAt);
  }

  async issueFinalArtifactCode(
    finalArtifactId: string,
    ownerId: string,
  ): Promise<IssuePublicVerificationResponseDto> {
    const artifact = await this.prisma.finalSignedArtifact.findFirst({
      where: {
        id: finalArtifactId,
        OR: [
          { contract: { createdBy: ownerId } },
          { appendix: { contract: { createdBy: ownerId } } },
        ],
        anchorItems: { some: { batch: { status: AnchorStatus.CONFIRMED } } },
      },
      select: { id: true },
    });
    if (!artifact) throw this.publicationTargetNotFound();

    const code = this.createCode();
    const codeHash = this.hashCode(code);
    const record = await this.prisma.publicVerification.upsert({
      where: { finalArtifactId: artifact.id },
      update: { codeHash, createdBy: ownerId },
      create: { codeHash, finalArtifactId: artifact.id, createdBy: ownerId },
      select: { updatedAt: true },
    });
    return this.toIssueResponse('FINAL_ARTIFACT', code, record.updatedAt);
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
    return this.verifyPublishedTarget(target, uploadedFileHash);
  }

  private async verifyPublishedTarget(
    target: PublishedTarget,
    uploadedFileHash: string | null,
  ): Promise<PublicVerificationResponseDto> {
    const result = await this.verificationService.verifyAnchorIntegrity(
      target.anchorTarget,
      target.fileHash,
      uploadedFileHash,
      'The published document no longer has a confirmed anchor.',
      'PUBLIC_VERIFICATION_ANCHOR_NOT_FOUND',
    );

    return {
      verified: result.verified,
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
      },
    };
  }

  private async findPublishedTarget(code: string): Promise<PublishedTarget> {
    const normalizedCode = code.trim();
    if (!PUBLIC_CODE_PATTERN.test(normalizedCode)) {
      throw this.publicVerificationNotFound();
    }

    const publication = await this.prisma.publicVerification.findUnique({
      where: { codeHash: this.hashCode(normalizedCode) },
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

  private toIssueResponse(
    targetType: PublishedTarget['targetType'],
    code: string,
    issuedAt: Date,
  ): IssuePublicVerificationResponseDto {
    const apiPrefix = this.configService
      .get<string>('API_PREFIX', 'api/v1')
      .replace(/^\/+|\/+$/g, '');
    return {
      targetType,
      verificationCode: code,
      verificationPath: `/${apiPrefix}/public/verification/${code}`,
      issuedAt: issuedAt.toISOString(),
    };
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
