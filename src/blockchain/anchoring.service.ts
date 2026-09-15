import {
  ConflictException,
  Injectable,
  NotFoundException,
  ServiceUnavailableException,
} from '@nestjs/common';
import { PrismaService } from '../database/prisma.service.js';
import { Prisma } from '../generated/prisma/client.js';
import {
  AnchorStatus,
  AnchoringStrategy,
  AppendixStatus,
  ContractStatus,
} from '../generated/prisma/enums.js';
import {
  AnchorBatchResponseDto,
  type AnchorResponseTarget,
} from './dto/anchor-batch-response.dto.js';
import { BlockchainService } from './blockchain.service.js';
import { MerkleService } from './merkle.service.js';

const ACTIVE_ANCHOR_STATUSES: AnchorStatus[] = [
  AnchorStatus.PENDING,
  AnchorStatus.SUBMITTED,
  AnchorStatus.CONFIRMED,
];

const ANCHORABLE_CONTRACT_STATUSES = new Set<ContractStatus>([
  ContractStatus.SIGNED,
  ContractStatus.ACTIVE,
  ContractStatus.EXPIRED,
  ContractStatus.ARCHIVED,
]);

const ANCHORABLE_APPENDIX_STATUSES = new Set<AppendixStatus>([
  AppendixStatus.SIGNED,
  AppendixStatus.ACTIVE,
  AppendixStatus.EXPIRED,
  AppendixStatus.ARCHIVED,
]);

const anchorBatchSelect = {
  id: true,
  merkleRoot: true,
  txHash: true,
  strategy: true,
  status: true,
  itemCount: true,
  gasUsed: true,
  blockNumber: true,
  createdAt: true,
  submittedAt: true,
  confirmedAt: true,
} as const;

interface AnchorReservation {
  batch: Prisma.AnchorBatchGetPayload<{ select: typeof anchorBatchSelect }>;
  target: AnchorResponseTarget;
}

@Injectable()
export class AnchoringService {
  constructor(
    private readonly prisma: PrismaService,
    private readonly merkleService: MerkleService,
    private readonly blockchainService: BlockchainService,
  ) {}

  async anchorContract(contractId: string, ownerId: string): Promise<AnchorBatchResponseDto> {
    const reservation = await this.reserveFrozenSigningVersion(contractId, ownerId);
    return this.submitReservation(reservation);
  }

  async anchorAppendix(appendixId: string, ownerId: string): Promise<AnchorBatchResponseDto> {
    const reservation = await this.reserveSignedAppendix(appendixId, ownerId);
    return this.submitReservation(reservation);
  }

  private async submitReservation(reservation: AnchorReservation): Promise<AnchorBatchResponseDto> {
    const submittedAt = new Date();

    try {
      await this.prisma.anchorBatch.update({
        where: { id: reservation.batch.id },
        data: { status: AnchorStatus.SUBMITTED, submittedAt },
        select: anchorBatchSelect,
      });
    } catch (error) {
      await this.markBatchFailed(reservation.batch.id, error);
      throw new ServiceUnavailableException({
        message: 'The anchor batch could not be prepared for blockchain submission.',
        code: 'ANCHOR_SUBMISSION_PREPARATION_FAILED',
      });
    }

    let blockchainResult: Awaited<ReturnType<BlockchainService['anchorBatch']>>;
    try {
      blockchainResult = await this.blockchainService.anchorBatch(reservation.batch.merkleRoot!);
    } catch (error) {
      await this.markBatchFailed(reservation.batch.id, error);
      throw new ServiceUnavailableException({
        message: 'The document could not be anchored to the blockchain.',
        code: 'BLOCKCHAIN_ANCHOR_FAILED',
      });
    }

    try {
      const confirmedBatch = await this.prisma.anchorBatch.update({
        where: { id: reservation.batch.id },
        data: {
          status: AnchorStatus.CONFIRMED,
          txHash: blockchainResult.txHash,
          blockNumber: BigInt(blockchainResult.blockNumber),
          gasUsed: BigInt(blockchainResult.gasUsed),
          confirmedAt: new Date(),
          errorMessage: null,
        },
        select: anchorBatchSelect,
      });

      return AnchorBatchResponseDto.fromRecord(confirmedBatch, reservation.target);
    } catch {
      // The transaction may already be final on-chain. Keep the database batch
      // SUBMITTED so a later reconciliation step cannot accidentally resubmit it.
      throw new ServiceUnavailableException({
        message: 'The blockchain anchor succeeded but its confirmation could not be persisted.',
        code: 'ANCHOR_CONFIRMATION_PERSIST_FAILED',
      });
    }
  }

  private async reserveFrozenSigningVersion(
    contractId: string,
    ownerId: string,
  ): Promise<AnchorReservation> {
    for (let attempt = 1; attempt <= 3; attempt += 1) {
      try {
        return await this.prisma.$transaction(
          async (transaction) => {
            const contract = await transaction.contract.findFirst({
              where: { id: contractId, createdBy: ownerId },
              select: {
                id: true,
                status: true,
                signingVersionId: true,
                signingVersion: {
                  select: { id: true, contractId: true, fileHash: true },
                },
                finalArtifact: {
                  select: { id: true, fileHash: true, sourceFileHash: true },
                },
              },
            });
            if (!contract) {
              throw new NotFoundException({
                message: 'Contract was not found.',
                code: 'CONTRACT_NOT_FOUND',
              });
            }
            if (!ANCHORABLE_CONTRACT_STATUSES.has(contract.status)) {
              throw new ConflictException({
                message: 'The contract must be fully signed before it can be anchored.',
                code: 'CONTRACT_NOT_READY_FOR_ANCHOR',
              });
            }
            if (!contract.signingVersionId || !contract.signingVersion) {
              throw new ConflictException({
                message: 'The contract has no frozen signing version.',
                code: 'CONTRACT_SIGNING_VERSION_NOT_FROZEN',
              });
            }
            if (
              contract.signingVersion.id !== contract.signingVersionId ||
              contract.signingVersion.contractId !== contract.id
            ) {
              throw new ConflictException({
                message: 'The frozen signing version does not belong to this contract.',
                code: 'CONTRACT_SIGNING_VERSION_INVALID',
              });
            }
            if (!contract.finalArtifact) {
              throw new ConflictException({
                message: 'The canonical final signed PDF has not been generated.',
                code: 'FINAL_ARTIFACT_NOT_READY',
              });
            }
            if (contract.finalArtifact.sourceFileHash !== contract.signingVersion.fileHash) {
              throw new ConflictException({
                message: 'The final artifact was not generated from the frozen signing version.',
                code: 'FINAL_ARTIFACT_SOURCE_MISMATCH',
              });
            }

            const existingAnchor = await transaction.anchorItem.findFirst({
              where: {
                OR: [
                  { contractVersionId: contract.signingVersionId },
                  { finalArtifactId: contract.finalArtifact.id },
                ],
                batch: { status: { in: ACTIVE_ANCHOR_STATUSES } },
              },
              select: { batch: { select: { status: true } } },
            });
            if (existingAnchor) {
              const confirmed = existingAnchor.batch.status === AnchorStatus.CONFIRMED;
              throw new ConflictException({
                message: confirmed
                  ? 'The frozen contract version has already been anchored.'
                  : 'The frozen contract version is already being anchored.',
                code: confirmed
                  ? 'CONTRACT_VERSION_ALREADY_ANCHORED'
                  : 'CONTRACT_VERSION_ANCHOR_IN_PROGRESS',
              });
            }

            const merkleResult = this.merkleService.buildMerkleRoot([
              contract.signingVersion.fileHash,
              contract.finalArtifact.fileHash,
            ]);
            const batch = await transaction.anchorBatch.create({
              data: {
                strategy: AnchoringStrategy.INDIVIDUAL,
                status: AnchorStatus.PENDING,
                itemCount: 2,
                merkleRoot: merkleResult.merkleRoot,
                items: {
                  create: [
                    {
                      contractVersionId: contract.signingVersionId,
                      leafHash: merkleResult.items[0].leafHash,
                      merkleProof: merkleResult.items[0].merkleProof,
                      position: merkleResult.items[0].position,
                    },
                    {
                      finalArtifactId: contract.finalArtifact.id,
                      leafHash: merkleResult.items[1].leafHash,
                      merkleProof: merkleResult.items[1].merkleProof,
                      position: merkleResult.items[1].position,
                    },
                  ],
                },
              },
              select: anchorBatchSelect,
            });

            return {
              batch,
              target: {
                contractVersionId: contract.signingVersionId,
                appendixId: null,
                finalArtifactId: contract.finalArtifact.id,
              },
            };
          },
          { isolationLevel: Prisma.TransactionIsolationLevel.Serializable },
        );
      } catch (error) {
        const retryable =
          error instanceof Prisma.PrismaClientKnownRequestError && error.code === 'P2034';
        if (!retryable || attempt === 3) {
          if (retryable) {
            throw new ConflictException({
              message: 'Another anchor request changed this contract. Please retry.',
              code: 'CONTRACT_ANCHOR_STATE_CHANGED',
            });
          }
          throw error;
        }
      }
    }

    throw new ConflictException({
      message: 'Unable to reserve the frozen contract version for anchoring.',
      code: 'CONTRACT_ANCHOR_STATE_CHANGED',
    });
  }

  private async reserveSignedAppendix(
    appendixId: string,
    ownerId: string,
  ): Promise<AnchorReservation> {
    for (let attempt = 1; attempt <= 3; attempt += 1) {
      try {
        return await this.prisma.$transaction(
          async (transaction) => {
            const appendix = await transaction.appendix.findFirst({
              where: { id: appendixId, contract: { createdBy: ownerId } },
              select: {
                id: true,
                status: true,
                fileHash: true,
                finalArtifact: {
                  select: { id: true, fileHash: true, sourceFileHash: true },
                },
              },
            });
            if (!appendix) {
              throw new NotFoundException({
                message: 'Appendix was not found.',
                code: 'APPENDIX_NOT_FOUND',
              });
            }
            if (!ANCHORABLE_APPENDIX_STATUSES.has(appendix.status)) {
              throw new ConflictException({
                message: 'The appendix must be fully signed before it can be anchored.',
                code: 'APPENDIX_NOT_READY_FOR_ANCHOR',
              });
            }
            if (!appendix.finalArtifact) {
              throw new ConflictException({
                message: 'The canonical final signed PDF has not been generated.',
                code: 'FINAL_ARTIFACT_NOT_READY',
              });
            }
            if (appendix.finalArtifact.sourceFileHash !== appendix.fileHash) {
              throw new ConflictException({
                message: 'The final artifact was not generated from the signed appendix source.',
                code: 'FINAL_ARTIFACT_SOURCE_MISMATCH',
              });
            }

            const existingAnchor = await transaction.anchorItem.findFirst({
              where: {
                OR: [{ appendixId: appendix.id }, { finalArtifactId: appendix.finalArtifact.id }],
                batch: { status: { in: ACTIVE_ANCHOR_STATUSES } },
              },
              select: { batch: { select: { status: true } } },
            });
            if (existingAnchor) {
              const confirmed = existingAnchor.batch.status === AnchorStatus.CONFIRMED;
              throw new ConflictException({
                message: confirmed
                  ? 'The appendix has already been anchored.'
                  : 'The appendix is already being anchored.',
                code: confirmed ? 'APPENDIX_ALREADY_ANCHORED' : 'APPENDIX_ANCHOR_IN_PROGRESS',
              });
            }

            const merkleResult = this.merkleService.buildMerkleRoot([
              appendix.fileHash,
              appendix.finalArtifact.fileHash,
            ]);
            const batch = await transaction.anchorBatch.create({
              data: {
                strategy: AnchoringStrategy.INDIVIDUAL,
                status: AnchorStatus.PENDING,
                itemCount: 2,
                merkleRoot: merkleResult.merkleRoot,
                items: {
                  create: [
                    {
                      appendixId: appendix.id,
                      leafHash: merkleResult.items[0].leafHash,
                      merkleProof: merkleResult.items[0].merkleProof,
                      position: merkleResult.items[0].position,
                    },
                    {
                      finalArtifactId: appendix.finalArtifact.id,
                      leafHash: merkleResult.items[1].leafHash,
                      merkleProof: merkleResult.items[1].merkleProof,
                      position: merkleResult.items[1].position,
                    },
                  ],
                },
              },
              select: anchorBatchSelect,
            });

            return {
              batch,
              target: {
                contractVersionId: null,
                appendixId: appendix.id,
                finalArtifactId: appendix.finalArtifact.id,
              },
            };
          },
          { isolationLevel: Prisma.TransactionIsolationLevel.Serializable },
        );
      } catch (error) {
        const retryable =
          error instanceof Prisma.PrismaClientKnownRequestError && error.code === 'P2034';
        if (!retryable || attempt === 3) {
          if (retryable) {
            throw new ConflictException({
              message: 'Another anchor request changed this appendix. Please retry.',
              code: 'APPENDIX_ANCHOR_STATE_CHANGED',
            });
          }
          throw error;
        }
      }
    }

    throw new ConflictException({
      message: 'Unable to reserve the appendix for anchoring.',
      code: 'APPENDIX_ANCHOR_STATE_CHANGED',
    });
  }

  private getErrorMessage(error: unknown): string {
    const message = error instanceof Error ? error.message : 'Blockchain transaction failed';
    return message.slice(0, 2_000);
  }

  private async markBatchFailed(batchId: string, error: unknown): Promise<void> {
    try {
      await this.prisma.anchorBatch.update({
        where: { id: batchId },
        data: {
          status: AnchorStatus.FAILED,
          errorMessage: this.getErrorMessage(error),
        },
        select: anchorBatchSelect,
      });
    } catch {
      // Preserve the submission failure as the primary error.
    }
  }
}
