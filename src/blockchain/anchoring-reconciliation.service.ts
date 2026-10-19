import {
  Injectable,
  Logger,
  type OnApplicationBootstrap,
  type OnApplicationShutdown,
} from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import { randomUUID } from 'node:crypto';
import { PrismaService } from '../database/prisma.service.js';
import { Prisma } from '../generated/prisma/client.js';
import { AnchorStatus } from '../generated/prisma/enums.js';
import { BlockchainService } from './blockchain.service.js';

const reconciliationBatchSelect = {
  id: true,
  status: true,
  merkleRoot: true,
  txHash: true,
  chainId: true,
  networkKey: true,
  deploymentId: true,
  contractAddress: true,
  executorAddress: true,
  requiredConfirmations: true,
  reconciliationAttempts: true,
  createdAt: true,
} as const;

type ReconciliationBatch = Prisma.AnchorBatchGetPayload<{
  select: typeof reconciliationBatchSelect;
}>;

@Injectable()
export class AnchoringReconciliationService
  implements OnApplicationBootstrap, OnApplicationShutdown
{
  private readonly logger = new Logger(AnchoringReconciliationService.name);
  private readonly enabled: boolean;
  private readonly intervalMs: number;
  private readonly batchSize: number;
  private readonly leaseMs: number;
  private readonly baseDelayMs: number;
  private readonly pendingTimeoutMs: number;
  private interval: NodeJS.Timeout | null = null;
  private running = false;

  constructor(
    private readonly prisma: PrismaService,
    private readonly blockchainService: BlockchainService,
    configService: ConfigService,
  ) {
    this.enabled = configService.get<boolean>('BLOCKCHAIN_RECONCILIATION_ENABLED') ?? true;
    this.intervalMs = configService.get<number>('BLOCKCHAIN_RECONCILIATION_INTERVAL_MS') ?? 15_000;
    this.batchSize = configService.get<number>('BLOCKCHAIN_RECONCILIATION_BATCH_SIZE') ?? 20;
    this.leaseMs = configService.get<number>('BLOCKCHAIN_RECONCILIATION_LEASE_MS') ?? 60_000;
    this.baseDelayMs =
      configService.get<number>('BLOCKCHAIN_RECONCILIATION_BASE_DELAY_MS') ?? 10_000;
    this.pendingTimeoutMs = configService.get<number>('BLOCKCHAIN_PENDING_TIMEOUT_MS') ?? 300_000;
  }

  onApplicationBootstrap(): void {
    if (!this.enabled || !this.blockchainService.isConfigured()) {
      this.logger.log('Blockchain receipt reconciliation is disabled or not configured.');
      return;
    }
    this.interval = setInterval(() => void this.reconcileDueBatches(), this.intervalMs);
    this.interval.unref();
    void this.reconcileDueBatches();
    this.logger.log(`Blockchain receipt reconciliation runs every ${this.intervalMs} ms.`);
  }

  onApplicationShutdown(): void {
    if (this.interval) clearInterval(this.interval);
    this.interval = null;
  }

  async reconcileDueBatches(): Promise<number> {
    if (this.running || !this.enabled || !this.blockchainService.isConfigured()) return 0;
    this.running = true;
    try {
      const now = new Date();
      const pendingCutoff = new Date(now.getTime() - this.pendingTimeoutMs);
      const identity = this.blockchainService.getConfiguredIdentity();
      const batches = await this.prisma.anchorBatch.findMany({
        where: {
          AND: [
            ...(identity.contractAddress
              ? [
                  {
                    contractAddress: {
                      equals: identity.contractAddress,
                      mode: 'insensitive' as const,
                    },
                    ...(identity.chainId !== null ? { chainId: identity.chainId } : {}),
                  },
                ]
              : []),
            { OR: [{ nextCheckAt: null }, { nextCheckAt: { lte: now } }] },
            {
              OR: [{ processingLockedUntil: null }, { processingLockedUntil: { lte: now } }],
            },
            {
              OR: [
                {
                  status: AnchorStatus.PENDING,
                  txHash: null,
                  createdAt: { lte: pendingCutoff },
                },
                { status: AnchorStatus.SUBMITTED, txHash: { not: null } },
              ],
            },
          ],
        },
        orderBy: [{ nextCheckAt: 'asc' }, { createdAt: 'asc' }],
        take: this.batchSize,
        select: reconciliationBatchSelect,
      });

      let claimed = 0;
      for (const batch of batches) {
        // Never recover a local reservation by looking for events on Amoy (or vice versa).
        if (!this.blockchainService.isCurrentDeployment(batch)) continue;
        if (await this.claimAndReconcile(batch, now)) claimed += 1;
      }
      return claimed;
    } catch (error) {
      this.logger.error(`Unable to load anchor batches for reconciliation: ${this.message(error)}`);
      return 0;
    } finally {
      this.running = false;
    }
  }

  private async claimAndReconcile(batch: ReconciliationBatch, now: Date): Promise<boolean> {
    const processingToken = randomUUID();
    const claim = await this.prisma.anchorBatch.updateMany({
      where: {
        id: batch.id,
        status: batch.status,
        ...(batch.status === AnchorStatus.PENDING ? { txHash: null } : { txHash: { not: null } }),
        OR: [{ processingLockedUntil: null }, { processingLockedUntil: { lte: now } }],
      },
      data: {
        processingToken,
        processingLockedUntil: new Date(now.getTime() + this.leaseMs),
      },
    });
    if (claim.count !== 1) return false;

    if (batch.status === AnchorStatus.PENDING) {
      await this.recoverClaimedReservation(batch, processingToken);
    } else {
      await this.reconcileClaimedBatch(batch, processingToken);
    }
    return true;
  }

  private async recoverClaimedReservation(
    batch: ReconciliationBatch,
    processingToken: string,
  ): Promise<void> {
    if (!batch.merkleRoot) {
      await this.failPendingReservation(
        batch.id,
        processingToken,
        'ANCHOR_RESERVATION_METADATA_INCOMPLETE',
        'The pending anchor reservation is missing its Merkle root.',
      );
      return;
    }

    try {
      const recovered = await this.blockchainService.findAnchorTransactionByMerkleRoot(
        batch.merkleRoot,
      );
      const checkedAt = new Date();
      if (!recovered) {
        await this.failPendingReservation(
          batch.id,
          processingToken,
          'ANCHOR_RESERVATION_EXPIRED',
          'The anchor reservation expired before a transaction hash was saved, and no matching on-chain event was found. The anchor can be retried.',
        );
        this.logger.warn(`Expired pending anchor reservation ${batch.id} was released for retry.`);
        return;
      }

      await this.prisma.anchorBatch.updateMany({
        where: {
          id: batch.id,
          status: AnchorStatus.PENDING,
          processingToken,
        },
        data: {
          status: AnchorStatus.SUBMITTED,
          txHash: recovered.txHash,
          networkKey: recovered.networkKey,
          chainId: recovered.chainId,
          contractAddress: recovered.contractAddress,
          deploymentId: recovered.deploymentId,
          executorAddress: recovered.executorAddress,
          walletNonce: recovered.walletNonce,
          onChainBatchId: recovered.onChainBatchId,
          requiredConfirmations: recovered.requiredConfirmations,
          blockNumber: recovered.blockNumber,
          blockHash: recovered.blockHash,
          gasUsed: recovered.gasUsed,
          broadcastAt: recovered.broadcastAt,
          submittedAt: recovered.broadcastAt,
          lastCheckedAt: checkedAt,
          nextCheckAt: checkedAt,
          reconciliationAttempts: { increment: 1 },
          failureCode: null,
          errorMessage: null,
          processingToken: null,
          processingLockedUntil: null,
        },
      });
      this.logger.log(`Recovered transaction metadata for pending anchor batch ${batch.id}.`);
    } catch (error) {
      const checkedAt = new Date();
      await this.prisma.anchorBatch.updateMany({
        where: {
          id: batch.id,
          status: AnchorStatus.PENDING,
          processingToken,
        },
        data: {
          lastCheckedAt: checkedAt,
          nextCheckAt: this.nextCheckAt(checkedAt, batch.reconciliationAttempts),
          reconciliationAttempts: { increment: 1 },
          processingToken: null,
          processingLockedUntil: null,
          errorMessage: this.truncate(this.message(error)),
        },
      });
      this.logger.warn(
        `Pending anchor batch ${batch.id} recovery will retry: ${this.message(error)}`,
      );
    }
  }

  private async reconcileClaimedBatch(
    batch: ReconciliationBatch,
    processingToken: string,
  ): Promise<void> {
    if (!batch.txHash || !batch.merkleRoot) {
      await this.failBatch(
        batch.id,
        processingToken,
        'ANCHOR_SUBMISSION_METADATA_INCOMPLETE',
        'A submitted anchor batch is missing its transaction hash or Merkle root.',
      );
      return;
    }

    try {
      const observation = await this.blockchainService.observeAnchorTransaction(batch.txHash, {
        chainId: batch.chainId,
        contractAddress: batch.contractAddress,
        executorAddress: batch.executorAddress,
        merkleRoot: batch.merkleRoot,
        requiredConfirmations: batch.requiredConfirmations,
      });
      const checkedAt = new Date();
      if (
        observation.state === 'PENDING' &&
        observation.anchoredBatch === null &&
        checkedAt.getTime() - batch.createdAt.getTime() >= this.pendingTimeoutMs &&
        (await this.blockchainService.isTransactionMissing(batch.txHash))
      ) {
        await this.failBatch(
          batch.id,
          processingToken,
          'ANCHOR_TRANSACTION_NOT_FOUND',
          'The transaction is absent from both receipts and the pending transaction pool after the timeout. Historical metadata is preserved; the owner can retry.',
        );
        return;
      }
      const sharedData = {
        observedConfirmations: observation.confirmations,
        blockNumber: observation.blockNumber,
        blockHash: observation.blockHash,
        gasUsed: observation.gasUsed,
        onChainBatchId: observation.anchoredBatch?.batchId ?? null,
        lastCheckedAt: checkedAt,
        reconciliationAttempts: { increment: 1 },
        processingToken: null,
        processingLockedUntil: null,
      } as const;

      if (observation.state === 'CONFIRMED') {
        await this.prisma.anchorBatch.updateMany({
          where: {
            id: batch.id,
            status: AnchorStatus.SUBMITTED,
            processingToken,
          },
          data: {
            ...sharedData,
            status: AnchorStatus.CONFIRMED,
            confirmedAt: checkedAt,
            nextCheckAt: null,
            failureCode: null,
            errorMessage: null,
          },
        });
        this.logger.log(`Anchor batch ${batch.id} is confirmed.`);
        return;
      }

      if (observation.state === 'FAILED') {
        await this.prisma.anchorBatch.updateMany({
          where: {
            id: batch.id,
            status: AnchorStatus.SUBMITTED,
            processingToken,
          },
          data: {
            ...sharedData,
            status: AnchorStatus.FAILED,
            nextCheckAt: null,
            failureCode: observation.failureCode,
            errorMessage: this.truncate(observation.failureMessage ?? 'Blockchain anchor failed.'),
          },
        });
        this.logger.warn(`Anchor batch ${batch.id} failed: ${observation.failureCode}`);
        return;
      }

      await this.prisma.anchorBatch.updateMany({
        where: {
          id: batch.id,
          status: AnchorStatus.SUBMITTED,
          processingToken,
        },
        data: {
          ...sharedData,
          nextCheckAt: this.nextCheckAt(checkedAt, batch.reconciliationAttempts),
          failureCode: null,
          errorMessage: null,
        },
      });
    } catch (error) {
      const checkedAt = new Date();
      await this.prisma.anchorBatch.updateMany({
        where: {
          id: batch.id,
          status: AnchorStatus.SUBMITTED,
          processingToken,
        },
        data: {
          lastCheckedAt: checkedAt,
          nextCheckAt: this.nextCheckAt(checkedAt, batch.reconciliationAttempts),
          reconciliationAttempts: { increment: 1 },
          processingToken: null,
          processingLockedUntil: null,
          errorMessage: this.truncate(this.message(error)),
        },
      });
      this.logger.warn(
        `Anchor batch ${batch.id} reconciliation will retry: ${this.message(error)}`,
      );
    }
  }

  private async failBatch(
    batchId: string,
    processingToken: string,
    failureCode: string,
    errorMessage: string,
  ): Promise<void> {
    await this.prisma.anchorBatch.updateMany({
      where: { id: batchId, status: AnchorStatus.SUBMITTED, processingToken },
      data: {
        status: AnchorStatus.FAILED,
        failureCode,
        errorMessage,
        nextCheckAt: null,
        lastCheckedAt: new Date(),
        reconciliationAttempts: { increment: 1 },
        processingToken: null,
        processingLockedUntil: null,
      },
    });
  }

  private async failPendingReservation(
    batchId: string,
    processingToken: string,
    failureCode: string,
    errorMessage: string,
  ): Promise<void> {
    await this.prisma.anchorBatch.updateMany({
      where: { id: batchId, status: AnchorStatus.PENDING, processingToken },
      data: {
        status: AnchorStatus.FAILED,
        failureCode,
        errorMessage,
        nextCheckAt: null,
        lastCheckedAt: new Date(),
        reconciliationAttempts: { increment: 1 },
        processingToken: null,
        processingLockedUntil: null,
      },
    });
  }

  private nextCheckAt(now: Date, previousAttempts: number): Date {
    const multiplier = 2 ** Math.min(previousAttempts, 5);
    return new Date(now.getTime() + Math.min(this.baseDelayMs * multiplier, 300_000));
  }

  private message(error: unknown): string {
    return error instanceof Error ? error.message : 'Unknown blockchain reconciliation error.';
  }

  private truncate(value: string): string {
    return value.slice(0, 2_000);
  }
}
