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
  const getWalletTransactionCount = jest.fn();
  const findMinedTransactionByNonce = jest.fn();
  const broadcastSignedTransaction = jest.fn();
  const findUnique = jest.fn();
  const getConfiguredIdentity = jest.fn();
  const prisma = {
    anchorBatch: { findMany, updateMany, findUnique },
  } as unknown as PrismaService;
  const blockchainService = {
    isConfigured: () => true,
    refreshRuntimeIdentity: async () => undefined,
    observeAnchorTransaction,
    findAnchorTransactionByMerkleRoot,
    getConfiguredIdentity,
    isCurrentDeployment,
    isTransactionMissing,
    getWalletTransactionCount,
    findMinedTransactionByNonce,
    broadcastSignedTransaction,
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
    chainInstanceId: null,
    contractAddress,
    executorAddress,
    requiredConfirmations: 3,
    reconciliationAttempts: 0,
    createdAt: new Date('2026-09-15T01:00:00.000Z'),
    lastCheckedAt: null,
    transactionHistory: [],
    missingChecks: 0,
    rebroadcastAttempts: 0,
    walletNonce: 9n,
  };

  beforeEach(() => {
    jest.clearAllMocks();
    isCurrentDeployment.mockReturnValue(true);
    getConfiguredIdentity.mockReturnValue({
      chainId: 80002n,
      contractAddress,
      chainInstanceId: null,
    });
    isTransactionMissing.mockResolvedValue(false);
    jest.useFakeTimers().setSystemTime(now);
    findMany.mockResolvedValue([batch]);
    updateMany.mockResolvedValue({ count: 1 });
    getWalletTransactionCount.mockResolvedValue(9n);
    findMinedTransactionByNonce.mockResolvedValue(null);
    broadcastSignedTransaction.mockResolvedValue(undefined);
    findUnique.mockResolvedValue(batch);
  });

  afterEach(() => jest.useRealTimers());

  it('loads only the current local instance, never the old or unidentified replay journal', async () => {
    const instance = `0x${'f'.repeat(64)}`;
    getConfiguredIdentity.mockReturnValue({
      chainId: 31337n,
      contractAddress,
      chainInstanceId: instance,
    });
    findMany.mockResolvedValue([]);
    await service.reconcileDueBatches();
    expect(findMany).toHaveBeenCalledWith(
      expect.objectContaining({
        where: expect.objectContaining({
          AND: expect.arrayContaining([
            expect.objectContaining({ chainId: 31337n, chainInstanceId: instance }),
          ]),
        }),
      }),
    );
    expect(broadcastSignedTransaction).not.toHaveBeenCalled();
  });

  it('selects and fails submitted batches without a hash instead of leaving them stuck', async () => {
    findMany.mockResolvedValue([{ ...batch, txHash: null }]);
    await expect(service.reconcileDueBatches()).resolves.toBe(1);
    expect(findMany).toHaveBeenCalledWith(
      expect.objectContaining({
        where: expect.objectContaining({
          AND: expect.arrayContaining([
            { OR: expect.arrayContaining([{ status: AnchorStatus.SUBMITTED }]) },
          ]),
        }),
      }),
    );
    expect(updateMany).toHaveBeenLastCalledWith(
      expect.objectContaining({
        data: expect.objectContaining({
          status: AnchorStatus.FAILED,
          failureCode: 'ANCHOR_SUBMISSION_METADATA_INCOMPLETE',
          nextCheckAt: null,
        }),
      }),
    );
    expect(observeAnchorTransaction).not.toHaveBeenCalled();
    expect(broadcastSignedTransaction).not.toHaveBeenCalled();
  });

  it('does not reconcile or mutate a batch from another deployment', async () => {
    isCurrentDeployment.mockReturnValue(false);
    await expect(service.reconcileDueBatches()).resolves.toBe(0);
    expect(updateMany).not.toHaveBeenCalled();
    expect(observeAnchorTransaction).not.toHaveBeenCalled();
  });

  it('does not release a missing transaction on the first RPC observation', async () => {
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
          missingChecks: 1,
          failureCode: 'ANCHOR_TRANSACTION_MISSING',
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
      chainInstanceId: null,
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
          errorMessage: expect.stringContaining('Blockchain RPC check failed'),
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
          failureCode: 'ANCHOR_PENDING_TOO_LONG',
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
      confirmations: 3,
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
          errorMessage: expect.stringContaining('Blockchain RPC check failed'),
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

  function missingBatch(extra = {}) {
    const record = { ...batch, missingChecks: 2, signedTransaction: '0x1234', ...extra };
    findMany.mockResolvedValue([record]);
    findUnique.mockResolvedValue(record);
    observeAnchorTransaction.mockResolvedValue({
      state: 'PENDING',
      confirmations: 0,
      anchoredBatch: null,
    });
    isTransactionMissing.mockResolvedValue(true);
    return record;
  }

  it('resends exactly the saved transaction after repeated missing checks', async () => {
    missingBatch();
    await service.reconcileDueBatches();
    expect(broadcastSignedTransaction).toHaveBeenCalledWith('0x1234', txHash, null);
    expect(updateMany).toHaveBeenCalledWith(
      expect.objectContaining({
        data: { rebroadcastAttempts: { increment: 1 }, lastBroadcastAttemptAt: now },
      }),
    );
    expect(updateMany).toHaveBeenLastCalledWith(
      expect.objectContaining({
        data: expect.objectContaining({ failureCode: 'ANCHOR_REBROADCAST' }),
      }),
    );
  });

  it('waits for cooldown after the initial retry burst without requiring admin action', async () => {
    missingBatch({
      rebroadcastAttempts: 3,
      lastBroadcastAttemptAt: new Date(now.getTime() - 60_000),
    });
    await service.reconcileDueBatches();
    expect(broadcastSignedTransaction).not.toHaveBeenCalled();
    expect(updateMany).toHaveBeenLastCalledWith(
      expect.objectContaining({
        data: expect.objectContaining({ failureCode: 'ANCHOR_REBROADCAST_COOLDOWN' }),
      }),
    );
  });

  it('automatically recovers an exhausted durable batch after cooldown without resetting its counter', async () => {
    missingBatch({
      rebroadcastAttempts: 3,
      lastBroadcastAttemptAt: new Date(now.getTime() - 900_000),
    });
    await service.reconcileDueBatches();
    expect(broadcastSignedTransaction).toHaveBeenCalledWith('0x1234', txHash, null);
    expect(updateMany).toHaveBeenCalledWith(
      expect.objectContaining({
        data: { rebroadcastAttempts: { increment: 1 }, lastBroadcastAttemptAt: now },
      }),
    );
    expect(updateMany).toHaveBeenLastCalledWith(
      expect.objectContaining({
        data: expect.objectContaining({
          failureCode: 'ANCHOR_REBROADCAST',
          transactionHistory: [expect.objectContaining({ automaticRecovery: true, txHash })],
        }),
      }),
    );
  });

  it('recovers legacy exhausted batches without a last-attempt timestamp using their submission time', async () => {
    missingBatch({ rebroadcastAttempts: 38, lastBroadcastAttemptAt: null });
    await service.reconcileDueBatches();
    expect(broadcastSignedTransaction).toHaveBeenCalledTimes(1);
  });

  it('honors persisted cooldown after restart even when recovery has already run many times', async () => {
    missingBatch({ rebroadcastAttempts: 38, lastBroadcastAttemptAt: now });
    const restarted = new AnchoringReconciliationService(prisma, blockchainService, configService);
    await restarted.reconcileDueBatches();
    expect(broadcastSignedTransaction).not.toHaveBeenCalled();
  });

  it('does not recover a future nonce after cooldown while an earlier nonce remains unmined', async () => {
    missingBatch({ rebroadcastAttempts: 3, lastBroadcastAttemptAt: null });
    getWalletTransactionCount.mockResolvedValue(1n);
    await service.reconcileDueBatches();
    expect(broadcastSignedTransaction).not.toHaveBeenCalled();
  });

  it('does not recover when automatic rebroadcast is explicitly disabled', async () => {
    missingBatch({ rebroadcastAttempts: 3 });
    const disabled = new AnchoringReconciliationService(prisma, blockchainService, {
      get: (key: string) =>
        key === 'BLOCKCHAIN_MAX_REBROADCAST_ATTEMPTS' ? 0 : configService.get(key),
    } as ConfigService);
    await disabled.reconcileDueBatches();
    expect(broadcastSignedTransaction).not.toHaveBeenCalled();
  });

  it('allows an explicit operator same-hash retry after the automatic budget is exhausted', async () => {
    missingBatch({ rebroadcastAttempts: 3, missingChecks: 3 });
    await service.checkNow(batchId, true);
    expect(broadcastSignedTransaction).toHaveBeenCalledWith('0x1234', txHash, null);
    expect(updateMany).toHaveBeenLastCalledWith(
      expect.objectContaining({
        data: expect.objectContaining({
          failureCode: 'ANCHOR_REBROADCAST',
          transactionHistory: [
            expect.objectContaining({ kind: 'REBROADCAST_ACKNOWLEDGED', txHash }),
          ],
        }),
      }),
    );
  });

  it('preserves retry budget for future nonces blocked behind a missing earlier transaction', async () => {
    missingBatch();
    getWalletTransactionCount.mockResolvedValue(1n);
    await service.reconcileDueBatches();
    expect(broadcastSignedTransaction).not.toHaveBeenCalled();
    expect(updateMany).toHaveBeenLastCalledWith(
      expect.objectContaining({
        data: expect.objectContaining({
          failureCode: 'ANCHOR_NONCE_GAP',
        }),
      }),
    );
    expect(
      updateMany.mock.calls.some(
        ([arg]) => 'rebroadcastAttempts' in (arg as { data: object }).data,
      ),
    ).toBe(false);
  });

  it('keeps a lost rebroadcast reply retryable with the same durable hash and history', async () => {
    missingBatch();
    broadcastSignedTransaction.mockRejectedValueOnce(
      new Error('timeout containing sensitive request'),
    );
    await service.reconcileDueBatches();
    expect(updateMany).toHaveBeenLastCalledWith(
      expect.objectContaining({
        data: expect.objectContaining({
          failureCode: 'ANCHOR_REBROADCAST_UNCERTAIN',
          transactionHistory: [expect.objectContaining({ kind: 'REBROADCAST_UNCERTAIN', txHash })],
        }),
      }),
    );
    expect((updateMany.mock.calls.at(-1)?.[0] as { data: object }).data).not.toHaveProperty(
      'status',
    );
  });

  it('does not broadcast if ownership is lost while reserving the retry attempt', async () => {
    missingBatch();
    updateMany.mockResolvedValueOnce({ count: 1 }).mockResolvedValueOnce({ count: 0 });
    await service.reconcileDueBatches();
    expect(broadcastSignedTransaction).not.toHaveBeenCalled();
  });

  it('does not time out a fresh submission just because its reservation is old', async () => {
    findMany.mockResolvedValue([{ ...batch, submittedAt: new Date(now.getTime() - 1_000) }]);
    observeAnchorTransaction.mockResolvedValue({
      state: 'PENDING',
      confirmations: 0,
      anchoredBatch: null,
    });
    await service.reconcileDueBatches();
    expect(isTransactionMissing).not.toHaveBeenCalled();
    expect(updateMany).toHaveBeenLastCalledWith(
      expect.objectContaining({ data: expect.objectContaining({ failureCode: null }) }),
    );
  });

  it('preserves confirmed receipt metadata when RPC temporarily returns null after restart', async () => {
    missingBatch({ status: AnchorStatus.CONFIRMED, blockHash, confirmedAt: now });
    await service.reconcileDueBatches();
    const data = (updateMany.mock.calls.at(-1)?.[0] as { data: object }).data;
    for (const field of ['status', 'confirmedAt', 'blockHash', 'transactionHistory', 'reorgCount'])
      expect(data).not.toHaveProperty(field);
    expect(broadcastSignedTransaction).not.toHaveBeenCalled();
  });

  it('adopts a mined replacement hash but does not accept its evidence yet', async () => {
    missingBatch();
    const replacement = `0x${'d'.repeat(64)}`;
    getWalletTransactionCount.mockResolvedValue(10n);
    findMinedTransactionByNonce.mockResolvedValue(replacement);
    await service.reconcileDueBatches();
    expect(findMinedTransactionByNonce).toHaveBeenCalledWith(executorAddress, 9n);
    expect(updateMany).toHaveBeenLastCalledWith(
      expect.objectContaining({
        data: expect.objectContaining({
          txHash: replacement,
          signedTransaction: null,
          failureCode: 'ANCHOR_TRANSACTION_REPLACED',
          transactionHistory: [expect.objectContaining({ txHash, replacementTxHash: replacement })],
        }),
      }),
    );
    expect(broadcastSignedTransaction).not.toHaveBeenCalled();
  });

  it('does not release or resend when a consumed nonce cannot be resolved', async () => {
    missingBatch();
    getWalletTransactionCount.mockResolvedValue(10n);
    await service.reconcileDueBatches();
    expect(updateMany).toHaveBeenLastCalledWith(
      expect.objectContaining({
        data: expect.objectContaining({ failureCode: 'ANCHOR_NONCE_CONSUMED_UNKNOWN' }),
      }),
    );
    expect(broadcastSignedTransaction).not.toHaveBeenCalled();
  });

  it('manual check never broadcasts, even when a same-hash retry would be eligible', async () => {
    missingBatch();
    await service.checkNow(batchId);
    expect(broadcastSignedTransaction).not.toHaveBeenCalled();
  });

  it('requires missing observations and retry budget for manual rebroadcast', async () => {
    missingBatch({ missingChecks: 0 });
    await expect(service.checkNow(batchId, true)).rejects.toMatchObject({
      response: expect.objectContaining({ code: 'ANCHOR_REBROADCAST_NOT_ALLOWED' }),
    });
    expect(broadcastSignedTransaction).not.toHaveBeenCalled();
  });

  it('demotes a confirmed batch after lost canonical evidence, preserving history', async () => {
    missingBatch({ status: AnchorStatus.CONFIRMED, blockHash, confirmedAt: now });
    observeAnchorTransaction.mockResolvedValue({
      state: 'PENDING',
      confirmations: 0,
      anchoredBatch: null,
      blockNumber: null,
      failureCode: 'ANCHOR_RECEIPT_NONCANONICAL',
    });
    await service.reconcileDueBatches();
    expect(updateMany).toHaveBeenLastCalledWith(
      expect.objectContaining({
        data: expect.objectContaining({
          status: AnchorStatus.SUBMITTED,
          confirmedAt: null,
          failureCode: 'ANCHOR_REORG_DETECTED',
          reorgCount: { increment: 1 },
          transactionHistory: [expect.objectContaining({ kind: 'REORG', txHash, blockHash })],
        }),
      }),
    );
    expect(broadcastSignedTransaction).not.toHaveBeenCalled();
    expect(findMany).toHaveBeenCalledWith(
      expect.objectContaining({
        where: expect.objectContaining({
          AND: expect.arrayContaining([
            expect.objectContaining({
              OR: expect.arrayContaining([
                expect.objectContaining({
                  status: AnchorStatus.CONFIRMED,
                  monitorUntil: { gt: now },
                }),
              ]),
            }),
          ]),
        }),
      }),
    );
  });

  it('does not demote confirmations solely because RPC is unavailable', async () => {
    findMany.mockResolvedValue([{ ...batch, status: AnchorStatus.CONFIRMED }]);
    observeAnchorTransaction.mockRejectedValue(new Error('RPC unavailable'));
    await service.reconcileDueBatches();
    const update = updateMany.mock.calls.at(-1)?.[0] as { data: Record<string, unknown> };
    expect(update.data).not.toHaveProperty('status');
  });

  it('does not make an under-confirmed replacement failure terminal', async () => {
    observeAnchorTransaction.mockResolvedValue({
      state: 'FAILED',
      confirmations: 1,
      anchoredBatch: null,
      failureCode: 'ANCHOR_EVENT_NOT_FOUND',
    });
    await service.reconcileDueBatches();
    expect(
      (updateMany.mock.calls.at(-1)?.[0] as { data: Record<string, unknown> }).data,
    ).not.toHaveProperty('status');
  });
});
