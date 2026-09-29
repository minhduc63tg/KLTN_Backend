import {
  ConflictException,
  Injectable,
  Logger,
  NotFoundException,
  type OnApplicationBootstrap,
  type OnApplicationShutdown,
} from '@nestjs/common';
import { randomUUID } from 'node:crypto';
import { PrismaService } from '../../database/prisma.service.js';
import { Prisma } from '../../generated/prisma/client.js';
import { FinalizationStatus, SignerStatus } from '../../generated/prisma/enums.js';
import { HashingService } from '../hashing/hashing.service.js';
import { CloudinaryService } from '../users/cloudinary.service.js';
import {
  FinalArtifactResponseDto,
  type FinalArtifactRecord,
  type SigningEvidenceRecord,
} from './dto/final-artifact-response.dto.js';
import { FinalPdfService, type FinalPdfSignatureInput } from './final-pdf.service.js';

const artifactSelect = {
  id: true,
  contractId: true,
  appendixId: true,
  sourceFileHash: true,
  evidenceHash: true,
  fileUrl: true,
  fileHash: true,
  formatVersion: true,
  generatedAt: true,
  createdAt: true,
} as const;

const evidenceSelect = {
  id: true,
  signerId: true,
  sourceDocumentHash: true,
  signatureImageHash: true,
  signaturePublicId: true,
  authorizationMethod: true,
  consentedAt: true,
  ipAddress: true,
  userAgent: true,
  createdAt: true,
  signer: {
    select: {
      fullName: true,
      email: true,
      signerRole: true,
      signedAt: true,
      status: true,
    },
  },
} as const;

interface ReadyDocument {
  targetType: 'CONTRACT' | 'APPENDIX';
  id: string;
  code: string;
  title: string;
  createdBy: string;
  sourceFileHash: string;
  sourceFilePublicId: string | null;
  artifact: FinalArtifactRecord | null;
  evidence: Array<
    SigningEvidenceRecord & {
      signaturePublicId: string;
      signer: SigningEvidenceRecord['signer'] & { status: SignerStatus };
    }
  >;
  signerCount: number;
}

type ArtifactTarget =
  | { contractId: string; appendixId?: never }
  | { appendixId: string; contractId?: never };

@Injectable()
export class FinalArtifactsService implements OnApplicationBootstrap, OnApplicationShutdown {
  private readonly logger = new Logger(FinalArtifactsService.name);
  private readonly retryIntervalMs = 30_000;
  private readonly staleProcessingMs = 5 * 60_000;
  private readonly maxAutomaticAttempts = 5;
  private retryTimer?: NodeJS.Timeout;
  private initialRetryTimer?: NodeJS.Timeout;
  private retryRunning = false;

  constructor(
    private readonly prisma: PrismaService,
    private readonly cloudinaryService: CloudinaryService,
    private readonly hashingService: HashingService,
    private readonly finalPdfService: FinalPdfService,
  ) {}

  onApplicationBootstrap(): void {
    this.initialRetryTimer = setTimeout(() => void this.retryPendingFinalizations(), 1_000);
    this.initialRetryTimer.unref();
    this.retryTimer = setInterval(
      () => void this.retryPendingFinalizations(),
      this.retryIntervalMs,
    );
    this.retryTimer.unref();
  }

  onApplicationShutdown(): void {
    if (this.initialRetryTimer) clearTimeout(this.initialRetryTimer);
    if (this.retryTimer) clearInterval(this.retryTimer);
  }

  async getForContract(contractId: string, ownerId: string): Promise<FinalArtifactResponseDto> {
    const document = await this.loadContract(contractId, ownerId);
    return this.mapExisting(document);
  }

  async getForAppendix(appendixId: string, ownerId: string): Promise<FinalArtifactResponseDto> {
    const document = await this.loadAppendix(appendixId, ownerId);
    return this.mapExisting(document);
  }

  async generateForContract(
    contractId: string,
    ownerId: string,
  ): Promise<FinalArtifactResponseDto> {
    return this.finalize(await this.loadContract(contractId, ownerId));
  }

  async generateForAppendix(
    appendixId: string,
    ownerId: string,
  ): Promise<FinalArtifactResponseDto> {
    return this.finalize(await this.loadAppendix(appendixId, ownerId));
  }

  async ensureForTarget(target: ArtifactTarget): Promise<void> {
    const document = target.contractId
      ? await this.loadContract(target.contractId)
      : await this.loadAppendix(target.appendixId!);
    await this.finalize(document);
  }

  private async retryPendingFinalizations(): Promise<void> {
    if (this.retryRunning) return;
    this.retryRunning = true;
    try {
      const [contracts, appendices] = await Promise.all([
        this.prisma.contract.findMany({
          where: {
            finalizationStatus: {
              in: [
                FinalizationStatus.PENDING,
                FinalizationStatus.PROCESSING,
                FinalizationStatus.FAILED,
              ],
            },
            finalizationAttempts: { lt: this.maxAutomaticAttempts },
          },
          select: {
            id: true,
            finalizationStatus: true,
            finalizationAttempts: true,
            updatedAt: true,
          },
          orderBy: { updatedAt: 'asc' },
          take: 20,
        }),
        this.prisma.appendix.findMany({
          where: {
            finalizationStatus: {
              in: [
                FinalizationStatus.PENDING,
                FinalizationStatus.PROCESSING,
                FinalizationStatus.FAILED,
              ],
            },
            finalizationAttempts: { lt: this.maxAutomaticAttempts },
          },
          select: {
            id: true,
            finalizationStatus: true,
            finalizationAttempts: true,
            updatedAt: true,
          },
          orderBy: { updatedAt: 'asc' },
          take: 20,
        }),
      ]);

      const now = Date.now();
      for (const contract of contracts) {
        if (!this.isRetryDue(contract, now)) continue;
        await this.retryTarget({ contractId: contract.id });
      }
      for (const appendix of appendices) {
        if (!this.isRetryDue(appendix, now)) continue;
        await this.retryTarget({ appendixId: appendix.id });
      }
    } catch (error) {
      this.logger.warn(
        `Unable to scan pending final artifacts: ${
          error instanceof Error ? error.message : String(error)
        }`,
      );
    } finally {
      this.retryRunning = false;
    }
  }

  private isRetryDue(
    document: {
      finalizationStatus: FinalizationStatus;
      finalizationAttempts: number;
      updatedAt: Date;
    },
    now: number,
  ): boolean {
    const age = now - document.updatedAt.getTime();
    if (document.finalizationStatus === FinalizationStatus.PENDING) return true;
    if (document.finalizationStatus === FinalizationStatus.PROCESSING) {
      return age >= this.staleProcessingMs;
    }
    const delay = Math.min(
      this.retryIntervalMs * 2 ** Math.max(document.finalizationAttempts - 1, 0),
      30 * 60_000,
    );
    return age >= delay;
  }

  private async retryTarget(target: ArtifactTarget): Promise<void> {
    try {
      await this.ensureForTarget(target);
    } catch (error) {
      const id = target.contractId ?? target.appendixId;
      this.logger.warn(
        `Automatic final artifact retry failed for ${id}: ${
          error instanceof Error ? error.message : String(error)
        }`,
      );
    }
  }

  private async finalize(document: ReadyDocument): Promise<FinalArtifactResponseDto> {
    await this.updateFinalizationState(document, FinalizationStatus.PROCESSING, null, true);
    try {
      const artifact = await this.generate(document);
      await this.updateFinalizationState(document, FinalizationStatus.READY, null);
      return artifact;
    } catch (error) {
      const message = error instanceof Error ? error.message : 'Unknown finalization error.';
      await this.updateFinalizationState(
        document,
        FinalizationStatus.FAILED,
        message.slice(0, 4_000),
      );
      throw error;
    }
  }

  private async updateFinalizationState(
    document: ReadyDocument,
    status: FinalizationStatus,
    error: string | null,
    incrementAttempts = false,
  ): Promise<void> {
    const data = {
      finalizationStatus: status,
      finalizationError: error,
      ...(incrementAttempts ? { finalizationAttempts: { increment: 1 } } : {}),
    };
    if (document.targetType === 'CONTRACT') {
      await this.prisma.contract.updateMany({
        where: { id: document.id },
        data,
      });
    } else {
      await this.prisma.appendix.updateMany({
        where: { id: document.id },
        data,
      });
    }
  }

  private async loadContract(contractId: string, ownerId?: string): Promise<ReadyDocument> {
    const contract = await this.prisma.contract.findFirst({
      where: { id: contractId, ...(ownerId ? { createdBy: ownerId } : {}) },
      select: {
        id: true,
        code: true,
        title: true,
        createdBy: true,
        signingVersion: { select: { fileHash: true, filePublicId: true } },
        finalArtifact: { select: artifactSelect },
        signers: {
          where: { appendixId: null },
          orderBy: [{ createdAt: 'asc' }, { id: 'asc' }],
          select: { status: true, evidence: { select: evidenceSelect } },
        },
      },
    });
    if (!contract) {
      throw new NotFoundException({
        message: 'Contract was not found.',
        code: 'CONTRACT_NOT_FOUND',
      });
    }
    if (!contract.signingVersion) {
      throw new ConflictException({
        message: 'The contract has no frozen signing version.',
        code: 'CONTRACT_SIGNING_VERSION_NOT_FROZEN',
      });
    }
    return {
      targetType: 'CONTRACT',
      id: contract.id,
      code: contract.code,
      title: contract.title,
      createdBy: contract.createdBy,
      sourceFileHash: contract.signingVersion.fileHash,
      sourceFilePublicId: contract.signingVersion.filePublicId,
      artifact: contract.finalArtifact,
      evidence: contract.signers.flatMap((signer) => (signer.evidence ? [signer.evidence] : [])),
      signerCount: contract.signers.length,
    };
  }

  private async loadAppendix(appendixId: string, ownerId?: string): Promise<ReadyDocument> {
    const appendix = await this.prisma.appendix.findFirst({
      where: {
        id: appendixId,
        ...(ownerId ? { contract: { createdBy: ownerId } } : {}),
      },
      select: {
        id: true,
        code: true,
        title: true,
        createdBy: true,
        fileHash: true,
        filePublicId: true,
        finalArtifact: { select: artifactSelect },
        signers: {
          orderBy: [{ createdAt: 'asc' }, { id: 'asc' }],
          select: { status: true, evidence: { select: evidenceSelect } },
        },
      },
    });
    if (!appendix) {
      throw new NotFoundException({
        message: 'Appendix was not found.',
        code: 'APPENDIX_NOT_FOUND',
      });
    }
    return {
      targetType: 'APPENDIX',
      id: appendix.id,
      code: appendix.code,
      title: appendix.title,
      createdBy: appendix.createdBy,
      sourceFileHash: appendix.fileHash,
      sourceFilePublicId: appendix.filePublicId,
      artifact: appendix.finalArtifact,
      evidence: appendix.signers.flatMap((signer) => (signer.evidence ? [signer.evidence] : [])),
      signerCount: appendix.signers.length,
    };
  }

  private mapExisting(document: ReadyDocument): FinalArtifactResponseDto {
    if (!document.artifact) {
      throw new NotFoundException({
        message: 'The final signed artifact has not been generated.',
        code: 'FINAL_ARTIFACT_NOT_FOUND',
      });
    }
    return FinalArtifactResponseDto.fromRecord(document.artifact, document.evidence);
  }

  private async generate(document: ReadyDocument): Promise<FinalArtifactResponseDto> {
    if (document.artifact)
      return FinalArtifactResponseDto.fromRecord(document.artifact, document.evidence);
    this.assertReady(document);

    const artifactId = randomUUID();
    const generatedAt = new Date();
    const manifest = this.createEvidenceManifest(document, artifactId, generatedAt);
    const manifestBuffer = Buffer.from(JSON.stringify(manifest), 'utf8');
    const evidenceHash = this.hashingService.hashBuffer(manifestBuffer);
    const sourceBytes = await this.cloudinaryService.downloadDocument(document.sourceFilePublicId!);
    this.assertHash(sourceBytes, document.sourceFileHash, 'SOURCE_DOCUMENT_HASH_MISMATCH');

    const signatures: FinalPdfSignatureInput[] = await Promise.all(
      document.evidence.map(async (evidence) => {
        const signatureBytes = await this.cloudinaryService.downloadSignatureImage(
          evidence.signaturePublicId,
        );
        this.assertHash(
          signatureBytes,
          evidence.signatureImageHash,
          'SIGNATURE_IMAGE_HASH_MISMATCH',
        );
        return {
          signerId: evidence.signerId,
          fullName: evidence.signer.fullName,
          email: evidence.signer.email,
          signerRole: evidence.signer.signerRole,
          signedAt: evidence.signer.signedAt!.toISOString(),
          authorizationMethod: evidence.authorizationMethod,
          sourceDocumentHash: evidence.sourceDocumentHash,
          signatureImageHash: evidence.signatureImageHash,
          signatureBytes,
        };
      }),
    );

    const pdfBuffer = await this.finalPdfService.create({
      artifactId,
      documentType: document.targetType,
      documentId: document.id,
      documentCode: document.code,
      documentTitle: document.title,
      sourceFileHash: document.sourceFileHash,
      sourceBytes,
      generatedAt,
      evidenceHash,
      evidenceManifest: manifestBuffer,
      signatures,
    });
    const fileHash = this.hashingService.hashBuffer(pdfBuffer);
    const uploaded = await this.cloudinaryService.uploadFinalArtifact(
      pdfBuffer,
      `${this.safeFileName(document.code)}-${artifactId}.pdf`,
    );

    try {
      const artifact = await this.prisma.$transaction(async (transaction) => {
        const created = await transaction.finalSignedArtifact.create({
          data: {
            id: artifactId,
            ...(document.targetType === 'CONTRACT'
              ? { contractId: document.id }
              : { appendixId: document.id }),
            sourceFileHash: document.sourceFileHash,
            evidenceHash,
            fileUrl: uploaded.secure_url,
            fileHash,
            filePublicId: uploaded.public_id,
            generatedAt,
          },
          select: artifactSelect,
        });
        await transaction.auditLog.create({
          data: {
            entityType: document.targetType,
            entityId: document.id,
            action: 'FINAL_SIGNED_ARTIFACT_CREATED',
            actorType: 'SYSTEM',
            metadata: {
              artifactId,
              sourceFileHash: document.sourceFileHash,
              evidenceHash,
              finalFileHash: fileHash,
              formatVersion: 'SIGNED_PDF_V1',
            },
          },
        });
        return created;
      });
      return FinalArtifactResponseDto.fromRecord(artifact, document.evidence);
    } catch (error) {
      await this.deleteUploadedArtifact(uploaded.public_id);
      if (error instanceof Prisma.PrismaClientKnownRequestError && error.code === 'P2002') {
        const winner = await this.findArtifact(document);
        if (winner) return FinalArtifactResponseDto.fromRecord(winner, document.evidence);
      }
      throw error;
    }
  }

  private assertReady(document: ReadyDocument): void {
    if (!document.sourceFilePublicId) {
      throw new ConflictException({
        message: 'The source document has no managed storage reference.',
        code: 'SOURCE_DOCUMENT_STORAGE_REFERENCE_MISSING',
      });
    }
    if (document.signerCount === 0 || document.evidence.length !== document.signerCount) {
      throw new ConflictException({
        message: 'Every signer must have immutable signing evidence before finalization.',
        code: 'SIGNING_EVIDENCE_INCOMPLETE',
      });
    }
    if (
      document.evidence.some(
        (evidence) =>
          evidence.signer.status !== SignerStatus.SIGNED ||
          !evidence.signer.signedAt ||
          evidence.sourceDocumentHash !== document.sourceFileHash,
      )
    ) {
      throw new ConflictException({
        message: 'The document is not ready for final artifact generation.',
        code: 'FINAL_ARTIFACT_NOT_READY',
      });
    }
  }

  private createEvidenceManifest(document: ReadyDocument, artifactId: string, generatedAt: Date) {
    return {
      formatVersion: 'SIGNED_PDF_V1',
      artifactId,
      document: {
        type: document.targetType,
        id: document.id,
        code: document.code,
        title: document.title,
        sourceFileHash: document.sourceFileHash,
      },
      generatedAt: generatedAt.toISOString(),
      signers: document.evidence.map((evidence) => ({
        evidenceId: evidence.id,
        signerId: evidence.signerId,
        fullName: evidence.signer.fullName,
        email: evidence.signer.email,
        signerRole: evidence.signer.signerRole,
        authorizationMethod: evidence.authorizationMethod,
        consentedAt: evidence.consentedAt.toISOString(),
        signedAt: evidence.signer.signedAt!.toISOString(),
        sourceDocumentHash: evidence.sourceDocumentHash,
        signatureImageHash: evidence.signatureImageHash,
        requestContextHash: this.hashingService.hashBuffer(
          Buffer.from(
            JSON.stringify({
              ipAddress: evidence.ipAddress,
              userAgent: evidence.userAgent,
            }),
            'utf8',
          ),
        ),
      })),
    };
  }

  private assertHash(buffer: Buffer, expectedHash: string, code: string): void {
    if (this.hashingService.hashBuffer(buffer) !== expectedHash) {
      throw new ConflictException({
        message: 'A stored signing resource no longer matches its recorded hash.',
        code,
      });
    }
  }

  private findArtifact(document: ReadyDocument): Promise<FinalArtifactRecord | null> {
    return this.prisma.finalSignedArtifact.findFirst({
      where:
        document.targetType === 'CONTRACT'
          ? { contractId: document.id }
          : { appendixId: document.id },
      select: artifactSelect,
    });
  }

  private async deleteUploadedArtifact(publicId: string): Promise<void> {
    try {
      await this.cloudinaryService.deleteDocument(publicId);
    } catch {
      // Preserve the database error as the primary failure.
    }
  }

  private safeFileName(value: string): string {
    return value.replace(/[^a-zA-Z0-9_-]+/g, '-').replace(/^-+|-+$/g, '') || 'document';
  }
}
