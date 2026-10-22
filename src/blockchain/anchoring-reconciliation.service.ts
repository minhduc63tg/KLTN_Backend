import {
  Injectable,
  ConflictException,
  NotFoundException,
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
  chainInstanceId: true,
  networkKey: true,
  deploymentId: true,
  contractAddress: true,
  executorAddress: true,
  requiredConfirmations: true,
  walletNonce: true,
  signedTransaction: true,
  transactionHistory: true,
  missingChecks: true,
  rebroadcastAttempts: true,
  lastBroadcastAttemptAt: true,
  blockHash: true,
  blockNumber: true,
  gasUsed: true,
  onChainBatchId: true,
  confirmedAt: true,
  monitorUntil: true,
  reorgCount: true,
  reconciliationAttempts: true,
  createdAt: true,
  lastCheckedAt: true,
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
  private readonly monitorMs: number;
  private readonly confirmedIntervalMs: number;
  private readonly missingThreshold: number;
  private readonly maxRebroadcasts: number;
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
    this.monitorMs = configService.get<number>('BLOCKCHAIN_REORG_MONITOR_MS') ?? 86_400_000;
    this.confirmedIntervalMs =
      configService.get<number>('BLOCKCHAIN_CONFIRMED_CHECK_INTERVAL_MS') ?? 60_000;
    this.missingThreshold = configService.get<number>('BLOCKCHAIN_MISSING_CHECK_THRESHOLD') ?? 3;
    this.maxRebroadcasts = configService.get<number>('BLOCKCHAIN_MAX_REBROADCAST_ATTEMPTS') ?? 3;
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
      await this.blockchainService.refreshRuntimeIdentity();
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
                    ...(identity.chainId === 31337n
                      ? { chainInstanceId: identity.chainInstanceId }
                      : {}),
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
                {
                  status: AnchorStatus.CONFIRMED,
                  txHash: { not: null },
                  monitorUntil: { gt: now },
                },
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

  private async claimAndReconcile(
    batch: ReconciliationBatch,
    now: Date,
    allowRebroadcast = true,
  ): Promise<boolean> {
    const processingToken = randomUUID();
    const claim = await this.prisma.anchorBatch.updateMany({
      where: {
        id: batch.id,
        status: batch.status,
        txHash: batch.txHash,
        lastCheckedAt: batch.lastCheckedAt,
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
      await this.reconcileClaimedBatch(batch, processingToken, allowRebroadcast);
    }
    return true;
  }

  async checkNow(id: string, allowRebroadcast = false): Promise<void> {
    await this.blockchainService.refreshRuntimeIdentity();
    const batch = await this.prisma.anchorBatch.findUnique({
      where: { id },
      select: reconciliationBatchSelect,
    });
    if (!batch)
      throw new NotFoundException({
        code: 'ANCHOR_BATCH_NOT_FOUND',
        message: 'Anchor batch was not found.',
      });
    if (!this.blockchainService.isCurrentDeployment(batch) || batch.status === AnchorStatus.FAILED)
      throw new ConflictException({
        code: 'ANCHOR_CHECK_NOT_ALLOWED',
        message: 'Only active or confirmed batches on the configured deployment can be checked.',
      });
    if (
      batch.status === AnchorStatus.PENDING &&
      Date.now() - batch.createdAt.getTime() < this.pendingTimeoutMs
    )
      throw new ConflictException({
        code: 'ANCHOR_CHECK_NOT_ALLOWED',
        message: 'The reservation is still being prepared. Wait before recovering it.',
      });
    if (batch.lastCheckedAt && Date.now() - batch.lastCheckedAt.getTime() < 10_000)
      throw new ConflictException({
        code: 'ANCHOR_BATCH_BUSY',
        message: 'The batch was just checked. Retry in ten seconds.',
      });
    if (
      allowRebroadcast &&
      (batch.status !== AnchorStatus.SUBMITTED ||
        !batch.signedTransaction ||
        batch.missingChecks < this.missingThreshold ||
        batch.rebroadcastAttempts >= this.maxRebroadcasts)
    )
      throw new ConflictException({
        code: 'ANCHOR_REBROADCAST_NOT_ALLOWED',
        message:
          'Same-hash rebroadcast requires repeated missing observations and available retry budget.',
      });
    if (!(await this.claimAndReconcile(batch, new Date(), allowRebroadcast)))
      throw new ConflictException({
        code: 'ANCHOR_BATCH_BUSY',
        message: 'A worker is already checking this batch.',
      });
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
          chainInstanceId: recovered.chainInstanceId,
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
    allowRebroadcast: boolean,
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
        chainInstanceId: batch.chainInstanceId,
        contractAddress: batch.contractAddress,
        executorAddress: batch.executorAddress,
        merkleRoot: batch.merkleRoot,
        requiredConfirmations: batch.requiredConfirmations,
      });
      const checkedAt = new Date();
      const blockChanged = Boolean(
        batch.blockHash && observation.blockHash && batch.blockHash !== observation.blockHash,
      );
      const historicalReceipt = {
        blockNumber: batch.blockNumber?.toString() ?? null,
        gasUsed: batch.gasUsed?.toString() ?? null,
        onChainBatchId: batch.onChainBatchId?.toString() ?? null,
        confirmedAt: batch.confirmedAt?.toISOString() ?? null,
      };
      if (batch.status === AnchorStatus.CONFIRMED && observation.state !== 'CONFIRMED') {
        await this.prisma.anchorBatch.updateMany({
          where: { id: batch.id, status: batch.status, processingToken },
          data: {
            status: AnchorStatus.SUBMITTED,
            observedConfirmations: observation.confirmations,
            confirmedAt: null,
            lastReorgAt: checkedAt,
            reorgCount: { increment: 1 },
            transactionHistory: this.history(batch, {
              ...historicalReceipt,
              kind: 'REORG',
              txHash: batch.txHash,
              blockHash: batch.blockHash,
              at: checkedAt.toISOString(),
            }),
            failureCode: 'ANCHOR_REORG_DETECTED',
            errorMessage:
              'Previously confirmed evidence changed or lost confirmation depth; checking canonical history again.',
            lastCheckedAt: checkedAt,
            nextCheckAt: this.nextCheckAt(checkedAt, 0),
            reconciliationAttempts: { increment: 1 },
            processingToken: null,
            processingLockedUntil: null,
          },
        });
        return;
      }
      if (
        observation.state === 'PENDING' &&
        observation.anchoredBatch === null &&
        checkedAt.getTime() - batch.createdAt.getTime() >= this.pendingTimeoutMs &&
        (await this.blockchainService.isTransactionMissing(batch.txHash))
      ) {
        await this.handleMissingTransaction(batch, processingToken, checkedAt, allowRebroadcast);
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
        missingChecks: 0,
        ...(blockChanged
          ? {
              lastReorgAt: checkedAt,
              reorgCount: { increment: 1 },
              transactionHistory: this.history(batch, {
                ...historicalReceipt,
                kind: 'REORG',
                txHash: batch.txHash,
                blockHash: batch.blockHash,
                replacementBlockHash: observation.blockHash,
                at: checkedAt.toISOString(),
              }),
            }
          : {}),
      } as const;

      if (observation.state === 'CONFIRMED') {
        await this.prisma.anchorBatch.updateMany({
          where: {
            id: batch.id,
            status: batch.status,
            processingToken,
          },
          data: {
            ...sharedData,
            status: AnchorStatus.CONFIRMED,
            confirmedAt: batch.confirmedAt ?? checkedAt,
            monitorUntil:
              batch.status === AnchorStatus.CONFIRMED && batch.monitorUntil
                ? batch.monitorUntil
                : new Date(checkedAt.getTime() + this.monitorMs),
            nextCheckAt:
              (batch.status === AnchorStatus.CONFIRMED
                ? (batch.monitorUntil?.getTime() ?? checkedAt.getTime() + this.monitorMs)
                : checkedAt.getTime() + this.monitorMs) > checkedAt.getTime()
                ? new Date(checkedAt.getTime() + this.confirmedIntervalMs)
                : null,
            failureCode: null,
            errorMessage: null,
          },
        });
        this.logger.log(`Anchor batch ${batch.id} is confirmed.`);
        return;
      }

      if (
        observation.state === 'FAILED' &&
        observation.confirmations >= batch.requiredConfirmations
      ) {
        await this.prisma.anchorBatch.updateMany({
          where: {
            id: batch.id,
            status: batch.status,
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
          failureCode:
            checkedAt.getTime() - batch.createdAt.getTime() >= this.pendingTimeoutMs
              ? 'ANCHOR_PENDING_TOO_LONG'
              : null,
          errorMessage:
            checkedAt.getTime() - batch.createdAt.getTime() >= this.pendingTimeoutMs
              ? 'The transaction is still pending or awaiting enough confirmations. No new transaction has been created.'
              : null,
        },
      });
    } catch (error) {
      const checkedAt = new Date();
      await this.prisma.anchorBatch.updateMany({
        where: {
          id: batch.id,
          status: batch.status,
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

  private history(
    batch: ReconciliationBatch,
    entry: Prisma.InputJsonObject,
  ): Prisma.InputJsonValue {
    return [
      ...(Array.isArray(batch.transactionHistory) ? batch.transactionHistory : []),
      entry,
    ] as Prisma.InputJsonValue;
  }

  private async handleMissingTransaction(
    batch: ReconciliationBatch,
    processingToken: string,
    now: Date,
    allowRebroadcast: boolean,
  ): Promise<void> {
    const missingChecks = (batch.missingChecks ?? 0) + 1;
    const data: Prisma.AnchorBatchUpdateManyMutationInput = {
      missingChecks,
      lastCheckedAt: now,
      nextCheckAt: this.nextCheckAt(now, batch.reconciliationAttempts),
      reconciliationAttempts: { increment: 1 },
      processingToken: null,
      processingLockedUntil: null,
      failureCode: 'ANCHOR_TRANSACTION_MISSING',
      errorMessage:
        'The configured RPC cannot find this transaction. Multiple checks are required; no new transaction will be created automatically.',
    };
    if (missingChecks >= this.missingThreshold) {
      const latestNonce =
        batch.executorAddress && batch.walletNonce != null
          ? await this.blockchainService.getWalletTransactionCount('latest', batch.executorAddress)
          : null;
      if (latestNonce !== null && latestNonce > batch.walletNonce!) {
        const replacement = await this.blockchainService.findMinedTransactionByNonce(
          batch.executorAddress!,
          batch.walletNonce!,
        );
        if (replacement && replacement !== batch.txHash) {
          // This hash is not trusted as an anchor yet. Normal observation validates
          // receipt, registry, root and executor before accepting or rejecting it.
          Object.assign(data, {
            txHash: replacement,
            signedTransaction: null,
            missingChecks: 0,
            observedConfirmations: 0,
            confirmedAt: null,
            nextCheckAt: now,
            failureCode: 'ANCHOR_TRANSACTION_REPLACED',
            errorMessage:
              'A mined transaction consumed the same nonce. Its anchor evidence will now be checked.',
            transactionHistory: this.history(batch, {
              kind: 'REPLACED',
              txHash: batch.txHash,
              replacementTxHash: replacement,
              at: now.toISOString(),
            }),
          });
        } else {
          data.failureCode = 'ANCHOR_NONCE_CONSUMED_UNKNOWN';
          data.errorMessage =
            'The nonce was consumed but the replacement is outside the bounded lookup window or unavailable. Operator review is required; do not send a new anchor blindly.';
        }
      } else if (
        allowRebroadcast &&
        batch.signedTransaction &&
        (batch.rebroadcastAttempts ?? 0) < this.maxRebroadcasts
      ) {
        // Count before broadcasting, under the batch lease. Even a timeout consumes
        // an attempt; restarts cannot create an unlimited gas/broadcast retry loop.
        const reserved = await this.prisma.anchorBatch.updateMany({
          where: { id: batch.id, status: batch.status, processingToken },
          data: { rebroadcastAttempts: { increment: 1 }, lastBroadcastAttemptAt: now },
        });
        if (reserved.count !== 1) return;
        try {
          await this.blockchainService.broadcastSignedTransaction(
            batch.signedTransaction,
            batch.txHash!,
            batch.chainInstanceId,
          );
          data.failureCode = 'ANCHOR_REBROADCAST';
          data.errorMessage =
            'The exact saved transaction was rebroadcast with the same hash, nonce and fees.';
          data.broadcastAt = now;
        } catch {
          data.failureCode = 'ANCHOR_REBROADCAST_UNCERTAIN';
          data.errorMessage =
            'The RPC did not acknowledge the same-hash rebroadcast. Receipt checks will continue.';
        }
      } else if (
        !batch.signedTransaction ||
        (batch.rebroadcastAttempts ?? 0) >= this.maxRebroadcasts
      ) {
        data.failureCode = 'ANCHOR_MANUAL_REVIEW_REQUIRED';
        data.errorMessage =
          'Automatic rebroadcast is exhausted or this legacy batch has no durable signed payload. Operator review is required; no new transaction was created.';
      }
    }
    await this.prisma.anchorBatch.updateMany({
      where: { id: batch.id, status: batch.status, processingToken },
      data,
    });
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
    const code = error && typeof error === 'object' && 'code' in error ? error.code : null;
    const safeCode = typeof code === 'string' && /^[A-Z0-9_]{1,80}$/.test(code) ? ` (${code})` : '';
    // Provider messages may contain credential-bearing RPC URLs or request data.
    return `Blockchain RPC check failed${safeCode}; retry scheduled. Inspect provider connectivity and configuration.`;
  }

  private truncate(value: string): string {
    return value.slice(0, 2_000);
  }
}
