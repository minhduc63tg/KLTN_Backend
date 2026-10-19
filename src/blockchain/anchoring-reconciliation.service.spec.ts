import { ConfigService } from '@nestjs/config';
import { jest } from '@jest/globals';
import { PrismaService } from '../database/prisma.service.js';
import { AnchorStatus } from '../generated/prisma/enums.js';
import { AnchoringReconciliationService } from './anchoring-reconciliation.service.js';
import { BlockchainService } from './blockchain.service.js';

describe('AnchoringReconciliationService', () => {
  const now = new Date('2026-09-15T02:00:00.000Z');
  const batchId = '701f95e8-ec23-4e43-88ef-b0c0183ba651';
  const txHash = `0x${'a'.repeat(64)}`;
  const merkleRoot = `0x${'b'.repeat(64)}`;
  const blockHash = `0x${'c'.repeat(64)}`;
  const contractAddress = '0x0000000000000000000000000000000000000010';
  const executorAddress = '0x0000000000000000000000000000000000000001';
  const findMany = jest.fn();
  const updateMany = jest.fn();
  const observeAnchorTransaction = jest.fn();
  const findAnchorTransactionByMerkleRoot = jest.fn();
  const isCurrentDeployment = jest.fn();
  const isTransactionMissing = jest.fn();
  const prisma = {
    anchorBatch: { findMany, updateMany },
  } as unknown as PrismaService;
  const blockchainService = {
    isConfigured: () => true,
    observeAnchorTransaction,
    findAnchorTransactionByMerkleRoot,
    getConfiguredIdentity: () => ({ chainId: 80002n, contractAddress }),
    isCurrentDeployment,
    isTransactionMissing,
  } as unknown as BlockchainService;
  const config = {
    BLOCKCHAIN_RECONCILIATION_ENABLED: true,
    BLOCKCHAIN_RECONCILIATION_INTERVAL_MS: 15_000,
    BLOCKCHAIN_RECONCILIATION_BATCH_SIZE: 20,
    BLOCKCHAIN_RECONCILIATION_LEASE_MS: 60_000,
    BLOCKCHAIN_RECONCILIATION_BASE_DELAY_MS: 10_000,
    BLOCKCHAIN_PENDING_TIMEOUT_MS: 300_000,
  };
  const configService = {
    get: (key: keyof typeof config) => config[key],
  } as ConfigService;
  const service = new AnchoringReconciliationService(prisma, blockchainService, configService);
  const batch = {
    id: batchId,
    status: AnchorStatus.SUBMITTED,
    merkleRoot,
    txHash,
    chainId: 80002n,
    contractAddress,
    executorAddress,
    requiredConfirmations: 3,
    reconciliationAttempts: 0,
    createdAt: new Date('2026-09-15T01:00:00.000Z'),
  };

  beforeEach(() => {
    jest.clearAllMocks();
    isCurrentDeployment.mockReturnValue(true);
    isTransactionMissing.mockResolvedValue(false);
    jest.useFakeTimers().setSystemTime(now);
    findMany.mockResolvedValue([batch]);
    updateMany.mockResolvedValue({ count: 1 });
  });

  afterEach(() => jest.useRealTimers());

  it('does not reconcile or mutate a batch from another deployment', async () => {
    isCurrentDeployment.mockReturnValue(false);
    await expect(service.reconcileDueBatches()).resolves.toBe(0);
    expect(updateMany).not.toHaveBeenCalled();
    expect(observeAnchorTransaction).not.toHaveBeenCalled();
  });

  it('releases a dropped transaction after timeout but preserves the original tx hash', async () => {
    observeAnchorTransaction.mockResolvedValue({
      state: 'PENDING',
      confirmations: 0,
      anchoredBatch: null,
    });
    isTransactionMissing.mockResolvedValue(true);
    await service.reconcileDueBatches();
    expect(updateMany).toHaveBeenLastCalledWith(
      expect.objectContaining({
        data: expect.objectContaining({
          status: AnchorStatus.FAILED,
          failureCode: 'ANCHOR_TRANSACTION_NOT_FOUND',
        }),
      }),
    );
    expect((updateMany.mock.calls.at(-1)?.[0] as { data: unknown }).data).not.toHaveProperty(
      'txHash',
    );
  });

  it('does not fail a recently submitted transaction before the timeout', async () => {
    findMany.mockResolvedValue([{ ...batch, createdAt: new Date(now.getTime() - 1_000) }]);
    observeAnchorTransaction.mockResolvedValue({
      state: 'PENDING',
      confirmations: 0,
      anchoredBatch: null,
    });
    isTransactionMissing.mockResolvedValue(true);
    await service.reconcileDueBatches();
    expect(isTransactionMissing).not.toHaveBeenCalled();
    expect((updateMany.mock.calls.at(-1)?.[0] as { data: unknown }).data).not.toHaveProperty(
      'status',
    );
  });

  it('claims a submitted batch and persists confirmed receipt/event metadata', async () => {
    observeAnchorTransaction.mockResolvedValue({
      state: 'CONFIRMED',
      confirmations: 3,
      blockNumber: 42n,
      blockHash,
      gasUsed: 12345n,
      anchoredBatch: {
        batchId: 7n,
        merkleRoot,
        timestamp: 1_789_142_400n,
        executor: executorAddress,
      },
      failureCode: null,
      failureMessage: null,
    });

    await expect(service.reconcileDueBatches()).resolves.toBe(1);

    expect(observeAnchorTransaction).toHaveBeenCalledWith(txHash, {
      chainId: 80002n,
      contractAddress,
      executorAddress,
      merkleRoot,
      requiredConfirmations: 3,
    });
    expect(updateMany).toHaveBeenLastCalledWith(
      expect.objectContaining({
        data: expect.objectContaining({
          status: AnchorStatus.CONFIRMED,
          observedConfirmations: 3,
          blockNumber: 42n,
          blockHash,
          gasUsed: 12345n,
          onChainBatchId: 7n,
          confirmedAt: now,
          processingToken: null,
        }),
      }),
    );
  });

  it('recovers transaction metadata for an expired pending reservation found on-chain', async () => {
    const pendingBatch = {
      ...batch,
      status: AnchorStatus.PENDING,
      txHash: null,
    };
    findMany.mockResolvedValue([pendingBatch]);
    findAnchorTransactionByMerkleRoot.mockResolvedValue({
      txHash,
      walletNonce: 9n,
      broadcastAt: new Date('2026-09-15T01:30:00.000Z'),
      networkKey: 'polygon-amoy',
      chainId: 80002n,
      contractAddress,
      deploymentId: 'contract-registry-v1',
      executorAddress,
      requiredConfirmations: 3,
      blockNumber: 42n,
      blockHash,
      gasUsed: 12345n,
      onChainBatchId: 7n,
    });

    await expect(service.reconcileDueBatches()).resolves.toBe(1);

    expect(findAnchorTransactionByMerkleRoot).toHaveBeenCalledWith(merkleRoot);
    expect(updateMany).toHaveBeenLastCalledWith(
      expect.objectContaining({
        where: expect.objectContaining({
          id: batchId,
          status: AnchorStatus.PENDING,
        }),
        data: expect.objectContaining({
          status: AnchorStatus.SUBMITTED,
          txHash,
          onChainBatchId: 7n,
          processingToken: null,
          nextCheckAt: now,
        }),
      }),
    );
  });

  it('releases an expired pending reservation when no on-chain event exists', async () => {
    findMany.mockResolvedValue([
      {
        ...batch,
        status: AnchorStatus.PENDING,
        txHash: null,
      },
    ]);
    findAnchorTransactionByMerkleRoot.mockResolvedValue(null);

    await service.reconcileDueBatches();

    expect(updateMany).toHaveBeenLastCalledWith(
      expect.objectContaining({
        data: expect.objectContaining({
          status: AnchorStatus.FAILED,
          failureCode: 'ANCHOR_RESERVATION_EXPIRED',
          nextCheckAt: null,
          processingToken: null,
        }),
      }),
    );
  });

  it('keeps a pending reservation retryable when its on-chain lookup fails', async () => {
    findMany.mockResolvedValue([
      {
        ...batch,
        status: AnchorStatus.PENDING,
        txHash: null,
      },
    ]);
    findAnchorTransactionByMerkleRoot.mockRejectedValue(new Error('RPC unavailable'));

    await service.reconcileDueBatches();

    expect(updateMany).toHaveBeenLastCalledWith(
      expect.objectContaining({
        data: expect.objectContaining({
          nextCheckAt: new Date(now.getTime() + 10_000),
          processingToken: null,
          processingLockedUntil: null,
          errorMessage: 'RPC unavailable',
        }),
      }),
    );
    expect(updateMany.mock.calls[1]?.[0]).not.toEqual(
      expect.objectContaining({
        data: expect.objectContaining({ status: AnchorStatus.FAILED }),
      }),
    );
  });

  it('keeps an unmined or under-confirmed batch submitted and schedules a retry', async () => {
    observeAnchorTransaction.mockResolvedValue({
      state: 'PENDING',
      confirmations: 1,
      blockNumber: 42n,
      blockHash,
      gasUsed: 12345n,
      anchoredBatch: null,
      failureCode: null,
      failureMessage: null,
    });

    await service.reconcileDueBatches();

    expect(updateMany).toHaveBeenLastCalledWith(
      expect.objectContaining({
        data: expect.objectContaining({
          observedConfirmations: 1,
          nextCheckAt: new Date(now.getTime() + 10_000),
          processingToken: null,
          errorMessage: null,
        }),
      }),
    );
    expect(updateMany.mock.calls[1]?.[0]).not.toEqual(
      expect.objectContaining({
        data: expect.objectContaining({ status: AnchorStatus.FAILED }),
      }),
    );
  });

  it('marks reverted or integrity-invalid transactions failed without retrying', async () => {
    observeAnchorTransaction.mockResolvedValue({
      state: 'FAILED',
      confirmations: 1,
      blockNumber: 42n,
      blockHash,
      gasUsed: 12345n,
      anchoredBatch: null,
      failureCode: 'ANCHOR_TRANSACTION_REVERTED',
      failureMessage: 'The blockchain transaction reverted.',
    });

    await service.reconcileDueBatches();

    expect(updateMany).toHaveBeenLastCalledWith(
      expect.objectContaining({
        data: expect.objectContaining({
          status: AnchorStatus.FAILED,
          failureCode: 'ANCHOR_TRANSACTION_REVERTED',
          nextCheckAt: null,
        }),
      }),
    );
  });

  it('treats RPC errors as retryable and releases the database lease', async () => {
    observeAnchorTransaction.mockRejectedValue(new Error('RPC unavailable'));

    await service.reconcileDueBatches();

    expect(updateMany).toHaveBeenLastCalledWith(
      expect.objectContaining({
        data: expect.objectContaining({
          nextCheckAt: new Date(now.getTime() + 10_000),
          processingToken: null,
          processingLockedUntil: null,
          errorMessage: 'RPC unavailable',
        }),
      }),
    );
  });

  it('does nothing when another worker already owns the lease', async () => {
    updateMany.mockResolvedValueOnce({ count: 0 });

    await expect(service.reconcileDueBatches()).resolves.toBe(0);
    expect(observeAnchorTransaction).not.toHaveBeenCalled();
    expect(updateMany).toHaveBeenCalledTimes(1);
  });
});
