import {
  ConflictException,
  Injectable,
  NotFoundException,
  ServiceUnavailableException,
} from '@nestjs/common';
import { PrismaService } from '../database/prisma.service.js';
import { AnchorStatus } from '../generated/prisma/enums.js';
import { HashingService } from '../modules/hashing/hashing.service.js';
import { AppendixVerificationResponseDto } from './dto/appendix-verification-response.dto.js';
import { ContractVersionVerificationResponseDto } from './dto/contract-version-verification-response.dto.js';
import { FinalArtifactVerificationResponseDto } from './dto/final-artifact-verification-response.dto.js';
import { BlockchainService } from './blockchain.service.js';
import { BlockchainEvidenceError } from './blockchain-evidence.error.js';
import type {
  BlockchainVerificationMetadataDto,
  BlockchainVerificationStatus,
} from './dto/blockchain-verification-metadata.dto.js';
import { MerkleService } from './merkle.service.js';
import type { MerkleProofStep } from './types/merkle-proof.type.js';
import type { PdfSignatureVerificationDto } from '../modules/digital-signature/dto/pdf-signature-verification.dto.js';
import {
  PdfSignatureVerificationService,
  pdfSignaturesVerdict,
} from '../modules/digital-signature/verify/pdf-signature-verification.service.js';

export type AnchorTargetWhere =
  | { contractVersionId: string; appendixId?: never }
  | { appendixId: string; contractVersionId?: never }
  | { finalArtifactId: string; contractVersionId?: never; appendixId?: never };

export interface AnchorIntegrityChecks {
  uploadedFileMatchesStoredHash: boolean | null;
  fileHashMatchesAnchor: boolean;
  merkleProofValid: boolean;
  transactionConfirmed: boolean;
  onChainRootMatches: boolean | null;
  /** On-chain executor is a published service wallet; null when the batch could not be read. */
  executorTrusted: boolean | null;
}

export interface AnchorIntegrityResult extends BlockchainVerificationMetadataDto {
  verified: boolean;
  anchorBatchId: string;
  fileHash: string;
  uploadedFileHash: string | null;
  merkleRoot: string;
  txHash: string;
  chainBatchId: string | null;
  chainTimestamp: string | null;
  executor: string | null;
  checks: AnchorIntegrityChecks;
}

@Injectable()
export class VerificationService {
  constructor(
    private readonly prisma: PrismaService,
    private readonly merkleService: MerkleService,
    private readonly blockchainService: BlockchainService,
    private readonly hashingService: HashingService,
    private readonly pdfSignatureVerification?: PdfSignatureVerificationService,
  ) {}

  async verifyContractVersion(
    contractVersionId: string,
    ownerId: string,
  ): Promise<ContractVersionVerificationResponseDto> {
    return this.verifyContractVersionHash(contractVersionId, ownerId, null);
  }

  async verifyContractVersionFile(
    contractVersionId: string,
    ownerId: string,
    fileBuffer: Buffer,
  ): Promise<ContractVersionVerificationResponseDto> {
    const uploadedFileHash = this.hashDocument(fileBuffer);
    return this.verifyContractVersionHash(contractVersionId, ownerId, uploadedFileHash);
  }

  async verifyAppendix(
    appendixId: string,
    ownerId: string,
  ): Promise<AppendixVerificationResponseDto> {
    return this.verifyAppendixHash(appendixId, ownerId, null);
  }

  async verifyAppendixFile(
    appendixId: string,
    ownerId: string,
    fileBuffer: Buffer,
  ): Promise<AppendixVerificationResponseDto> {
    const uploadedFileHash = this.hashDocument(fileBuffer);
    return this.verifyAppendixHash(appendixId, ownerId, uploadedFileHash);
  }

  async verifyFinalArtifact(
    finalArtifactId: string,
    ownerId: string,
  ): Promise<FinalArtifactVerificationResponseDto> {
    return this.verifyFinalArtifactHash(finalArtifactId, ownerId, null);
  }

  /** PAdES signature report for an uploaded PDF; null when signature checking is unavailable. */
  async inspectPdfSignatures(fileBuffer: Buffer): Promise<PdfSignatureVerificationDto | null> {
    return (await this.pdfSignatureVerification?.verify(fileBuffer)) ?? null;
  }

  async verifyFinalArtifactFile(
    finalArtifactId: string,
    ownerId: string,
    fileBuffer: Buffer,
  ): Promise<FinalArtifactVerificationResponseDto> {
    this.hashingService.assertFinalPdf(fileBuffer);
    const uploadedFileHash = this.hashingService.hashBuffer(fileBuffer);
    const pdfSignatures = await this.inspectPdfSignatures(fileBuffer);
    return this.verifyFinalArtifactHash(finalArtifactId, ownerId, uploadedFileHash, pdfSignatures);
  }

  private async verifyContractVersionHash(
    contractVersionId: string,
    ownerId: string,
    uploadedFileHash: string | null,
  ): Promise<ContractVersionVerificationResponseDto> {
    const version = await this.prisma.contractVersion.findFirst({
      where: {
        id: contractVersionId,
        contract: { createdBy: ownerId, signingVersionId: contractVersionId },
      },
      select: { id: true, contractId: true, fileHash: true },
    });
    if (!version) {
      throw new NotFoundException({
        message: 'Frozen contract version was not found.',
        code: 'FROZEN_CONTRACT_VERSION_NOT_FOUND',
      });
    }

    const result = await this.verifyAnchorIntegrity(
      { contractVersionId: version.id },
      version.fileHash,
      uploadedFileHash,
      'No confirmed anchor exists for this frozen contract version.',
      'CONTRACT_VERSION_ANCHOR_NOT_FOUND',
    );

    return {
      verified: result.verified,
      blockchainStatus: result.blockchainStatus,
      chainId: result.chainId,
      configuredChainId: result.configuredChainId,
      contractAddress: result.contractAddress,
      contractId: version.contractId,
      contractVersionId: version.id,
      anchorBatchId: result.anchorBatchId,
      fileHash: result.fileHash,
      uploadedFileHash: result.uploadedFileHash,
      merkleRoot: result.merkleRoot,
      txHash: result.txHash,
      chainBatchId: result.chainBatchId,
      chainTimestamp: result.chainTimestamp,
      executor: result.executor,
      checks: {
        uploadedFileMatchesVersion: result.checks.uploadedFileMatchesStoredHash,
        fileHashMatchesAnchor: result.checks.fileHashMatchesAnchor,
        merkleProofValid: result.checks.merkleProofValid,
        transactionConfirmed: result.checks.transactionConfirmed,
        onChainRootMatches: result.checks.onChainRootMatches,
        executorTrusted: result.checks.executorTrusted,
      },
    };
  }

  private async verifyAppendixHash(
    appendixId: string,
    ownerId: string,
    uploadedFileHash: string | null,
  ): Promise<AppendixVerificationResponseDto> {
    const appendix = await this.prisma.appendix.findFirst({
      where: { id: appendixId, contract: { createdBy: ownerId } },
      select: { id: true, contractId: true, fileHash: true },
    });
    if (!appendix) {
      throw new NotFoundException({
        message: 'Appendix was not found.',
        code: 'APPENDIX_NOT_FOUND',
      });
    }

    const result = await this.verifyAnchorIntegrity(
      { appendixId: appendix.id },
      appendix.fileHash,
      uploadedFileHash,
      'No confirmed anchor exists for this appendix.',
      'APPENDIX_ANCHOR_NOT_FOUND',
    );

    return {
      verified: result.verified,
      blockchainStatus: result.blockchainStatus,
      chainId: result.chainId,
      configuredChainId: result.configuredChainId,
      contractAddress: result.contractAddress,
      contractId: appendix.contractId,
      appendixId: appendix.id,
      anchorBatchId: result.anchorBatchId,
      fileHash: result.fileHash,
      uploadedFileHash: result.uploadedFileHash,
      merkleRoot: result.merkleRoot,
      txHash: result.txHash,
      chainBatchId: result.chainBatchId,
      chainTimestamp: result.chainTimestamp,
      executor: result.executor,
      checks: {
        uploadedFileMatchesAppendix: result.checks.uploadedFileMatchesStoredHash,
        fileHashMatchesAnchor: result.checks.fileHashMatchesAnchor,
        merkleProofValid: result.checks.merkleProofValid,
        transactionConfirmed: result.checks.transactionConfirmed,
        onChainRootMatches: result.checks.onChainRootMatches,
        executorTrusted: result.checks.executorTrusted,
      },
    };
  }

  private async verifyFinalArtifactHash(
    finalArtifactId: string,
    ownerId: string,
    uploadedFileHash: string | null,
    pdfSignatures: PdfSignatureVerificationDto | null = null,
  ): Promise<FinalArtifactVerificationResponseDto> {
    const artifact = await this.prisma.finalSignedArtifact.findFirst({
      where: {
        id: finalArtifactId,
        OR: [
          { contract: { createdBy: ownerId } },
          { appendix: { contract: { createdBy: ownerId } } },
        ],
      },
      select: { id: true, contractId: true, appendixId: true, fileHash: true },
    });
    if (!artifact) {
      throw new NotFoundException({
        message: 'Final signed artifact was not found.',
        code: 'FINAL_ARTIFACT_NOT_FOUND',
      });
    }

    const result = await this.verifyAnchorIntegrity(
      { finalArtifactId: artifact.id },
      artifact.fileHash,
      uploadedFileHash,
      'No confirmed anchor exists for this final signed artifact.',
      'FINAL_ARTIFACT_ANCHOR_NOT_FOUND',
    );
    const targetType = artifact.contractId ? 'CONTRACT' : 'APPENDIX';
    const documentId = artifact.contractId ?? artifact.appendixId;
    if (!documentId) throw new Error('A final artifact must have exactly one document target.');
    const pdfSignaturesValid = pdfSignaturesVerdict(pdfSignatures);

    return {
      // A broken or post-edited PAdES signature fails verification even if hashes match.
      verified: result.verified && pdfSignaturesValid !== false,
      blockchainStatus: result.blockchainStatus,
      chainId: result.chainId,
      configuredChainId: result.configuredChainId,
      contractAddress: result.contractAddress,
      finalArtifactId: artifact.id,
      targetType,
      documentId,
      anchorBatchId: result.anchorBatchId,
      fileHash: result.fileHash,
      uploadedFileHash: result.uploadedFileHash,
      merkleRoot: result.merkleRoot,
      txHash: result.txHash,
      chainBatchId: result.chainBatchId,
      chainTimestamp: result.chainTimestamp,
      executor: result.executor,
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

  async verifyAnchorIntegrity(
    targetWhere: AnchorTargetWhere,
    storedFileHash: string,
    uploadedFileHash: string | null,
    missingAnchorMessage: string,
    missingAnchorCode: string,
  ): Promise<AnchorIntegrityResult> {
    try {
      await this.blockchainService.refreshRuntimeIdentity();
    } catch {
      throw new ServiceUnavailableException({
        code: 'BLOCKCHAIN_VERIFICATION_UNAVAILABLE',
        message:
          'Blockchain identity is temporarily unavailable. No integrity verdict was inferred.',
      });
    }
    const identity = this.blockchainService.getConfiguredIdentity();
    const select = {
      leafHash: true,
      merkleProof: true,
      batch: {
        select: {
          id: true,
          merkleRoot: true,
          txHash: true,
          chainId: true,
          chainInstanceId: true,
          contractAddress: true,
          deploymentId: true,
          networkKey: true,
          requiredConfirmations: true,
        },
      },
    } as const;
    // Prefer evidence on the current network. A historical local anchor is only a fallback.
    let anchorItem = await this.prisma.anchorItem.findFirst({
      where: {
        ...targetWhere,
        batch: {
          status: AnchorStatus.CONFIRMED,
          ...(identity.chainId === 31337n ? { chainInstanceId: identity.chainInstanceId } : {}),
          ...(identity.chainId !== null ? { chainId: identity.chainId } : {}),
          ...(identity.contractAddress
            ? {
                contractAddress: { equals: identity.contractAddress, mode: 'insensitive' as const },
              }
            : {}),
        },
      },
      select,
      orderBy: { batch: { confirmedAt: 'desc' } },
    });
    if (!anchorItem && (identity.chainId !== null || identity.contractAddress)) {
      anchorItem = await this.prisma.anchorItem.findFirst({
        where: { ...targetWhere, batch: { status: AnchorStatus.CONFIRMED } },
        select,
        orderBy: { batch: { confirmedAt: 'desc' } },
      });
    }
    if (!anchorItem) {
      throw new NotFoundException({
        message: missingAnchorMessage,
        code: missingAnchorCode,
      });
    }
    if (!anchorItem.batch.merkleRoot || !anchorItem.batch.txHash) {
      throw new ConflictException({
        message: 'The confirmed anchor record is incomplete.',
        code: 'ANCHOR_RECORD_INCOMPLETE',
      });
    }

    const proof = this.parseProof(anchorItem.merkleProof);
    const hashToVerify = uploadedFileHash ?? storedFileHash;
    const uploadedFileMatchesStoredHash = uploadedFileHash
      ? this.hashesEqual(uploadedFileHash, storedFileHash)
      : null;
    const fileHashMatchesAnchor = this.hashesEqual(storedFileHash, anchorItem.leafHash);
    const merkleProofValid =
      proof !== null &&
      this.merkleService.verifyProof(hashToVerify, proof, anchorItem.batch.merkleRoot);

    let onChainBatch: Awaited<ReturnType<BlockchainService['getAnchoredBatch']>> = null;
    let blockchainStatus: BlockchainVerificationStatus = 'TRANSACTION_NOT_FOUND';
    try {
      if (
        identity.chainId !== null &&
        anchorItem.batch.chainId !== null &&
        identity.chainId !== anchorItem.batch.chainId
      ) {
        blockchainStatus = 'NETWORK_MISMATCH';
      } else {
        onChainBatch = await this.blockchainService.getAnchoredBatch(anchorItem.batch.txHash, {
          chainId: anchorItem.batch.chainId,
          chainInstanceId: anchorItem.batch.chainInstanceId ?? null,
          contractAddress: anchorItem.batch.contractAddress,
          requiredConfirmations: anchorItem.batch.requiredConfirmations,
        });
      }
    } catch (error) {
      if (error instanceof BlockchainEvidenceError) {
        blockchainStatus = error.code;
      } else {
        throw new ServiceUnavailableException({
          message: 'Blockchain verification is temporarily unavailable.',
          code: 'BLOCKCHAIN_VERIFICATION_UNAVAILABLE',
        });
      }
    }

    const transactionConfirmed = onChainBatch !== null;
    const onChainRootMatches =
      onChainBatch === null
        ? null
        : this.hashesEqual(onChainBatch.merkleRoot, anchorItem.batch.merkleRoot);
    // Anyone may call anchorBatch: accept only anchors written by a published service wallet,
    // judged against configuration rather than the (possibly tampered) database record.
    const executorTrusted =
      onChainBatch === null ? null : this.blockchainService.isTrustedExecutor(onChainBatch.executor);
    if (onChainBatch) {
      blockchainStatus = !onChainRootMatches
        ? 'EVIDENCE_MISMATCH'
        : executorTrusted
          ? 'VERIFIED'
          : 'EXECUTOR_MISMATCH';
    }
    const checks = {
      uploadedFileMatchesStoredHash,
      fileHashMatchesAnchor,
      merkleProofValid,
      transactionConfirmed,
      onChainRootMatches,
      executorTrusted,
    };

    return {
      verified:
        blockchainStatus === 'VERIFIED' &&
        Object.values(checks).every((check) => check === null || check === true),
      blockchainStatus,
      chainId: anchorItem.batch.chainId?.toString() ?? null,
      configuredChainId: identity.chainId?.toString() ?? null,
      contractAddress: anchorItem.batch.contractAddress,
      anchorBatchId: anchorItem.batch.id,
      fileHash: storedFileHash,
      uploadedFileHash,
      merkleRoot: anchorItem.batch.merkleRoot,
      txHash: anchorItem.batch.txHash,
      chainBatchId: onChainBatch?.batchId.toString() ?? null,
      chainTimestamp: onChainBatch?.timestamp.toString() ?? null,
      executor: onChainBatch?.executor ?? null,
      checks,
    };
  }

  private hashDocument(fileBuffer: Buffer): string {
    this.hashingService.assertSupportedDocument(fileBuffer);
    return this.hashingService.hashBuffer(fileBuffer);
  }

  private parseProof(value: unknown): MerkleProofStep[] | null {
    if (!Array.isArray(value)) return null;

    const proof: MerkleProofStep[] = [];
    for (const entry of value) {
      if (!entry || typeof entry !== 'object' || Array.isArray(entry)) return null;
      const hash = Reflect.get(entry, 'hash');
      const position = Reflect.get(entry, 'position');
      if (typeof hash !== 'string' || (position !== 'left' && position !== 'right')) {
        return null;
      }
      proof.push({ hash, position });
    }
    return proof;
  }

  private hashesEqual(first: string, second: string): boolean {
    return first.trim().toLowerCase() === second.trim().toLowerCase();
  }
}
