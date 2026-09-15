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
  merkleRoot: true,
  txHash: true,
  chainId: true,
  contractAddress: true,
  executorAddress: true,
  requiredConfirmations: true,
  reconciliationAttempts: true,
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
      const batches = await this.prisma.anchorBatch.findMany({
        where: {
          status: AnchorStatus.SUBMITTED,
          txHash: { not: null },
          AND: [
            { OR: [{ nextCheckAt: null }, { nextCheckAt: { lte: now } }] },
            {
              OR: [{ processingLockedUntil: null }, { processingLockedUntil: { lte: now } }],
            },
          ],
        },
        orderBy: [{ nextCheckAt: 'asc' }, { submittedAt: 'asc' }],
        take: this.batchSize,
        select: reconciliationBatchSelect,
      });

      let claimed = 0;
      for (const batch of batches) {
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
        status: AnchorStatus.SUBMITTED,
        OR: [{ processingLockedUntil: null }, { processingLockedUntil: { lte: now } }],
      },
      data: {
        processingToken,
        processingLockedUntil: new Date(now.getTime() + this.leaseMs),
      },
    });
    if (claim.count !== 1) return false;

    await this.reconcileClaimedBatch(batch, processingToken);
    return true;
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
