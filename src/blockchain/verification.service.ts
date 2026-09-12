import {
  ConflictException,
  Injectable,
  NotFoundException,
  ServiceUnavailableException,
} from '@nestjs/common';
import { PrismaService } from '../database/prisma.service.js';
import { AnchorStatus } from '../generated/prisma/enums.js';
import { HashingService } from '../modules/hashing/hashing.service.js';
import { ContractVersionVerificationResponseDto } from './dto/contract-version-verification-response.dto.js';
import { BlockchainService } from './blockchain.service.js';
import { MerkleService } from './merkle.service.js';
import type { MerkleProofStep } from './types/merkle-proof.type.js';

@Injectable()
export class VerificationService {
  constructor(
    private readonly prisma: PrismaService,
    private readonly merkleService: MerkleService,
    private readonly blockchainService: BlockchainService,
    private readonly hashingService: HashingService,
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
    this.hashingService.assertSupportedDocument(fileBuffer);
    const uploadedFileHash = this.hashingService.hashBuffer(fileBuffer);
    return this.verifyContractVersionHash(contractVersionId, ownerId, uploadedFileHash);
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

    const anchorItem = await this.prisma.anchorItem.findFirst({
      where: {
        contractVersionId: version.id,
        batch: { status: AnchorStatus.CONFIRMED },
      },
      select: {
        leafHash: true,
        merkleProof: true,
        batch: {
          select: { id: true, merkleRoot: true, txHash: true },
        },
      },
      orderBy: { batch: { confirmedAt: 'desc' } },
    });
    if (!anchorItem) {
      throw new NotFoundException({
        message: 'No confirmed anchor exists for this frozen contract version.',
        code: 'CONTRACT_VERSION_ANCHOR_NOT_FOUND',
      });
    }
    if (!anchorItem.batch.merkleRoot || !anchorItem.batch.txHash) {
      throw new ConflictException({
        message: 'The confirmed anchor record is incomplete.',
        code: 'ANCHOR_RECORD_INCOMPLETE',
      });
    }

    const proof = this.parseProof(anchorItem.merkleProof);
    const hashToVerify = uploadedFileHash ?? version.fileHash;
    const uploadedFileMatchesVersion = uploadedFileHash
      ? this.hashesEqual(uploadedFileHash, version.fileHash)
      : null;
    const fileHashMatchesAnchor = this.hashesEqual(version.fileHash, anchorItem.leafHash);
    const merkleProofValid =
      proof !== null &&
      this.merkleService.verifyProof(hashToVerify, proof, anchorItem.batch.merkleRoot);

    let onChainBatch;
    try {
      onChainBatch = await this.blockchainService.getAnchoredBatch(anchorItem.batch.txHash);
    } catch {
      throw new ServiceUnavailableException({
        message: 'Blockchain verification is temporarily unavailable.',
        code: 'BLOCKCHAIN_VERIFICATION_UNAVAILABLE',
      });
    }

    const transactionConfirmed = onChainBatch !== null;
    const onChainRootMatches =
      onChainBatch !== null &&
      this.hashesEqual(onChainBatch.merkleRoot, anchorItem.batch.merkleRoot);
    const checks = {
      uploadedFileMatchesVersion,
      fileHashMatchesAnchor,
      merkleProofValid,
      transactionConfirmed,
      onChainRootMatches,
    };

    return {
      verified: Object.values(checks).every((check) => check === null || check === true),
      contractId: version.contractId,
      contractVersionId: version.id,
      anchorBatchId: anchorItem.batch.id,
      fileHash: version.fileHash,
      uploadedFileHash,
      merkleRoot: anchorItem.batch.merkleRoot,
      txHash: anchorItem.batch.txHash,
      chainBatchId: onChainBatch?.batchId.toString() ?? null,
      chainTimestamp: onChainBatch?.timestamp.toString() ?? null,
      executor: onChainBatch?.executor ?? null,
      checks,
    };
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
