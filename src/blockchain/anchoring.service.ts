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
import { BlockchainService, type BlockchainDeploymentMetadata } from './blockchain.service.js';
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
  networkKey: true,
  chainId: true,
  contractAddress: true,
  deploymentId: true,
  executorAddress: true,
  walletNonce: true,
  onChainBatchId: true,
  requiredConfirmations: true,
  observedConfirmations: true,
  blockHash: true,
  failureCode: true,
  errorMessage: true,
  reconciliationAttempts: true,
  createdAt: true,
  broadcastAt: true,
  submittedAt: true,
  lastCheckedAt: true,
  nextCheckAt: true,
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
    const deployment = await this.blockchainService.getDeploymentMetadata();
    const reservation = await this.reserveFrozenSigningVersion(contractId, ownerId, deployment);
    return this.submitReservation(reservation);
  }

  async anchorAppendix(appendixId: string, ownerId: string): Promise<AnchorBatchResponseDto> {
    const deployment = await this.blockchainService.getDeploymentMetadata();
    const reservation = await this.reserveSignedAppendix(appendixId, ownerId, deployment);
    return this.submitReservation(reservation);
  }

  async getOwnedBatch(batchId: string, ownerId: string): Promise<AnchorBatchResponseDto> {
    const ownedItem = await this.prisma.anchorItem.findFirst({
      where: {
        batchId,
        OR: [
          { contractVersion: { contract: { createdBy: ownerId } } },
          { appendix: { contract: { createdBy: ownerId } } },
          { finalArtifact: { contract: { createdBy: ownerId } } },
          { finalArtifact: { appendix: { contract: { createdBy: ownerId } } } },
        ],
      },
      select: {
        batch: {
          select: {
            ...anchorBatchSelect,
            items: {
              select: {
                contractVersionId: true,
                appendixId: true,
                finalArtifactId: true,
              },
            },
          },
        },
      },
    });
    if (!ownedItem) {
      throw new NotFoundException({
        message: 'Anchor batch was not found.',
        code: 'ANCHOR_BATCH_NOT_FOUND',
      });
    }
    const sourceItem = ownedItem.batch.items.find(
      (item) => item.contractVersionId || item.appendixId,
    );
    const finalItem = ownedItem.batch.items.find((item) => item.finalArtifactId);
    if (!sourceItem) {
      throw new ConflictException({
        message: 'The anchor batch target metadata is incomplete.',
        code: 'ANCHOR_BATCH_TARGET_INCOMPLETE',
      });
    }
    const response = AnchorBatchResponseDto.fromRecord(ownedItem.batch, {
      contractVersionId: sourceItem.contractVersionId,
      appendixId: sourceItem.appendixId,
      finalArtifactId: finalItem?.finalArtifactId ?? null,
    });
    response.isCurrentDeployment = this.blockchainService.isCurrentDeployment(ownedItem.batch);
    return response;
  }

  async releaseMissingAnchor(batchId: string, ownerId: string): Promise<AnchorBatchResponseDto> {
    const batch = await this.getOwnedBatch(batchId, ownerId);
    if (batch.status !== AnchorStatus.CONFIRMED || !batch.txHash || !batch.isCurrentDeployment) {
      throw new ConflictException({
        message: 'Only a confirmed anchor on the current deployment can be checked for recovery.',
        code: 'ANCHOR_RECOVERY_NOT_ALLOWED',
      });
    }
    try {
      const existing = await this.blockchainService.getAnchoredBatch(batch.txHash, {
        chainId: batch.chainId ? BigInt(batch.chainId) : null,
        contractAddress: batch.contractAddress,
      });
      if (existing || !(await this.blockchainService.isTransactionMissing(batch.txHash))) {
        throw new ConflictException({
          message: 'The transaction still exists. Do not anchor it again.',
          code: 'ANCHOR_EVIDENCE_STILL_PRESENT',
        });
      }
    } catch (error) {
      if (error instanceof ConflictException) throw error;
      throw new ServiceUnavailableException({
        message: 'Recovery requires a successful RPC check; no anchor state was changed.',
        code: 'BLOCKCHAIN_VERIFICATION_UNAVAILABLE',
      });
    }
    const released = await this.prisma.anchorBatch.updateMany({
      where: { id: batchId, status: AnchorStatus.CONFIRMED, txHash: batch.txHash },
      data: {
        status: AnchorStatus.FAILED,
        failureCode: 'ANCHOR_EVIDENCE_MISSING',
        errorMessage:
          'The previously confirmed transaction no longer exists on this network. Historical transaction, proof and confirmation metadata are preserved. The owner may create a new anchor with a new timestamp.',
        lastCheckedAt: new Date(),
        nextCheckAt: null,
      },
    });
    if (released.count !== 1)
      throw new ConflictException({
        message: 'Anchor state changed during recovery.',
        code: 'ANCHOR_RECOVERY_STATE_CHANGED',
      });
    return this.getOwnedBatch(batchId, ownerId);
  }

  async getLatestForContractVersion(
    contractVersionId: string,
    ownerId: string,
  ): Promise<AnchorBatchResponseDto> {
    const item = await this.findLatestAnchorItem({
      contractVersionId,
      contractVersion: { contract: { createdBy: ownerId } },
    });
    if (!item) {
      throw new NotFoundException({
        message: 'No anchor operation was found for this contract version.',
        code: 'ANCHOR_NOT_FOUND',
      });
    }
    return this.getOwnedBatch(item.batchId, ownerId);
  }

  async getLatestForAppendix(appendixId: string, ownerId: string): Promise<AnchorBatchResponseDto> {
    const item = await this.findLatestAnchorItem({
      appendixId,
      appendix: { contract: { createdBy: ownerId } },
    });
    if (!item) {
      throw new NotFoundException({
        message: 'No anchor operation was found for this appendix.',
        code: 'ANCHOR_NOT_FOUND',
      });
    }
    return this.getOwnedBatch(item.batchId, ownerId);
  }

  private async findLatestAnchorItem(where: Prisma.AnchorItemWhereInput) {
    const identity = this.blockchainService.getConfiguredIdentity();
    const scoped = Boolean(identity.contractAddress || identity.chainId !== null);
    const item = await this.prisma.anchorItem.findFirst({
      where: {
        ...where,
        ...(scoped
          ? {
              batch: {
                ...(identity.chainId !== null ? { chainId: identity.chainId } : {}),
                ...(identity.contractAddress
                  ? {
                      contractAddress: {
                        equals: identity.contractAddress,
                        mode: 'insensitive' as const,
                      },
                    }
                  : {}),
              },
            }
          : {}),
      },
      orderBy: { batch: { createdAt: 'desc' } },
      select: { batchId: true },
    });
    if (item || !scoped) return item;
    return this.prisma.anchorItem.findFirst({
      where,
      orderBy: { batch: { createdAt: 'desc' } },
      select: { batchId: true },
    });
  }

  private async submitReservation(reservation: AnchorReservation): Promise<AnchorBatchResponseDto> {
    let blockchainResult: Awaited<ReturnType<BlockchainService['broadcastAnchorBatch']>>;
    try {
      blockchainResult = await this.blockchainService.broadcastAnchorBatch(
        reservation.batch.merkleRoot!,
      );
    } catch (error) {
      await this.markBatchFailed(reservation.batch.id, 'BLOCKCHAIN_BROADCAST_FAILED', error);
      if (error instanceof ServiceUnavailableException) throw error;
      throw new ServiceUnavailableException({
        message: 'The blockchain transaction could not be broadcast.',
        code: 'BLOCKCHAIN_BROADCAST_FAILED',
      });
    }

    try {
      const submittedBatch = await this.persistBroadcastResult(
        reservation.batch.id,
        blockchainResult,
      );
      return {
        ...AnchorBatchResponseDto.fromRecord(submittedBatch, reservation.target),
        isCurrentDeployment: true,
      };
    } catch {
      // Never mark this reservation FAILED: the transaction has already been broadcast.
      throw new ServiceUnavailableException({
        message: 'The transaction was broadcast but its hash could not be persisted.',
        code: 'ANCHOR_SUBMISSION_PERSIST_FAILED',
      });
    }
  }

  private async persistBroadcastResult(
    batchId: string,
    result: Awaited<ReturnType<BlockchainService['broadcastAnchorBatch']>>,
  ): Promise<Prisma.AnchorBatchGetPayload<{ select: typeof anchorBatchSelect }>> {
    let lastError: unknown;
    for (let attempt = 1; attempt <= 3; attempt += 1) {
      try {
        return await this.prisma.anchorBatch.update({
          where: { id: batchId },
          data: {
            status: AnchorStatus.SUBMITTED,
            txHash: result.txHash,
            networkKey: result.networkKey,
            chainId: result.chainId,
            contractAddress: result.contractAddress,
            deploymentId: result.deploymentId,
            executorAddress: result.executorAddress,
            walletNonce: result.walletNonce,
            requiredConfirmations: result.requiredConfirmations,
            broadcastAt: result.broadcastAt,
            submittedAt: result.broadcastAt,
            nextCheckAt: result.broadcastAt,
            failureCode: null,
            errorMessage: null,
          },
          select: anchorBatchSelect,
        });
      } catch (error) {
        lastError = error;
      }
    }
    throw lastError;
  }

  private async reserveFrozenSigningVersion(
    contractId: string,
    ownerId: string,
    deployment: BlockchainDeploymentMetadata,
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
                batch: this.activeDeploymentFilter(deployment),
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
                ...this.deploymentFields(deployment),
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
    deployment: BlockchainDeploymentMetadata,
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
                batch: this.activeDeploymentFilter(deployment),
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
                ...this.deploymentFields(deployment),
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

  private activeDeploymentFilter(
    deployment: BlockchainDeploymentMetadata,
  ): Prisma.AnchorBatchWhereInput {
    return {
      status: { in: ACTIVE_ANCHOR_STATUSES },
      OR: [
        // Legacy reservations with no identity remain blocked until explicitly checked.
        { chainId: null },
        {
          chainId: deployment.chainId,
          contractAddress: { equals: deployment.contractAddress, mode: 'insensitive' },
        },
      ],
    };
  }

  private deploymentFields(deployment: BlockchainDeploymentMetadata) {
    return {
      networkKey: deployment.networkKey,
      chainId: deployment.chainId,
      contractAddress: deployment.contractAddress,
      deploymentId: deployment.deploymentId,
      executorAddress: deployment.executorAddress,
      requiredConfirmations: deployment.requiredConfirmations,
    };
  }

  private getErrorMessage(error: unknown): string {
    const message = error instanceof Error ? error.message : 'Blockchain transaction failed';
    return message.slice(0, 2_000);
  }

  private async markBatchFailed(
    batchId: string,
    failureCode: string,
    error: unknown,
  ): Promise<void> {
    try {
      await this.prisma.anchorBatch.update({
        where: { id: batchId },
        data: {
          status: AnchorStatus.FAILED,
          failureCode,
          errorMessage: this.getErrorMessage(error),
          nextCheckAt: null,
        },
        select: anchorBatchSelect,
      });
    } catch {
      // Preserve the submission failure as the primary error.
    }
  }
}
