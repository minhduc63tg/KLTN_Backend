import { jest } from '@jest/globals';
import { Logger } from '@nestjs/common';
import { PrismaService } from '../database/prisma.service.js';
import { AnchorStatus } from '../generated/prisma/enums.js';
import { BlockchainService } from './blockchain.service.js';
import { AnchorSubmissionService } from './anchor-submission.service.js';

describe('AnchorSubmissionService durable journal', () => {
  const id = '701f95e8-ec23-4e43-88ef-b0c0183ba651';
  const root = `0x${'a'.repeat(64)}`;
  const txHash = `0x${'b'.repeat(64)}`;
  const identity = {
    chainId: 31337n,
    chainInstanceId: `0x${'c'.repeat(64)}`,
    contractAddress: '0x0000000000000000000000000000000000000010',
    executorAddress: '0x0000000000000000000000000000000000000001',
    networkKey: 'local',
    deploymentId: 'test',
    requiredConfirmations: 1,
  };
  const query = jest.fn();
  const findUniqueOrThrow = jest.fn();
  const findFirst = jest.fn();
  const update = jest.fn();
  const updateMany = jest.fn();
  const getWalletTransactionCount = jest.fn();
  const prepareAnchorTransaction = jest.fn();
  const broadcastSignedTransaction = jest.fn();
  let committed = false;
  const tx = { $queryRaw: query, anchorBatch: { findUniqueOrThrow, findFirst, update } };
  const prisma = {
    anchorBatch: { updateMany },
    $transaction: jest.fn(async (callback: (value: unknown) => Promise<unknown>) => {
      const result = await callback(tx);
      committed = true;
      return result;
    }),
  } as unknown as PrismaService;
  const blockchain = {
    getDeploymentMetadata: async () => identity,
    getWalletTransactionCount,
    prepareAnchorTransaction,
    broadcastSignedTransaction,
  } as unknown as BlockchainService;
  const service = new AnchorSubmissionService(prisma, blockchain);

  beforeEach(() => {
    jest.clearAllMocks();
    committed = false;
    query.mockResolvedValue([{ locked: true }]);
    findUniqueOrThrow.mockResolvedValue({
      id,
      status: AnchorStatus.PENDING,
      txHash: null,
      chainInstanceId: identity.chainInstanceId,
    });
    findFirst.mockResolvedValue(null);
    getWalletTransactionCount.mockResolvedValue(5n);
    prepareAnchorTransaction.mockImplementation(async (_root, nonce) => ({
      ...identity,
      txHash,
      walletNonce: nonce,
      signedTransaction: '0x1234',
    }));
    update.mockImplementation(async ({ data }: { data: Record<string, unknown> }) => ({
      id,
      merkleRoot: root,
      ...data,
    }));
    updateMany.mockResolvedValue({ count: 1 });
    broadcastSignedTransaction.mockImplementation(async () => {
      expect(committed).toBe(true);
    });
  });

  it('commits hash, nonce and signed payload before the first RPC broadcast', async () => {
    await expect(service.submit(id, root)).resolves.toMatchObject({
      txHash,
      status: AnchorStatus.SUBMITTED,
    });
    expect(update).toHaveBeenCalledWith(
      expect.objectContaining({
        data: expect.objectContaining({ txHash, signedTransaction: '0x1234', walletNonce: 5n }),
      }),
    );
    expect(query).toHaveBeenCalledTimes(2); // wallet advisory lock + reservation row lock
    expect(broadcastSignedTransaction).toHaveBeenCalledWith(
      '0x1234',
      txHash,
      identity.chainInstanceId,
    );
  });

  it('blocks allocation when a durable transaction is missing from the RPC pending nonce', async () => {
    findFirst.mockResolvedValueOnce({ walletNonce: 7n, status: AnchorStatus.SUBMITTED });
    await expect(service.submit(id, root)).rejects.toMatchObject({
      response: expect.objectContaining({ code: 'BLOCKCHAIN_WALLET_NONCE_GAP' }),
    });
    expect(prepareAnchorTransaction).not.toHaveBeenCalled();
    expect(broadcastSignedTransaction).not.toHaveBeenCalled();
  });

  it('respects a higher pending RPC nonce from external wallet activity', async () => {
    findFirst.mockResolvedValueOnce({ walletNonce: 2n, status: AnchorStatus.CONFIRMED });
    await service.submit(id, root);
    expect(prepareAnchorTransaction).toHaveBeenCalledWith(root, 5n);
  });

  it('allocates the next nonce only after the RPC sees the preceding durable transaction', async () => {
    findFirst.mockResolvedValueOnce({ walletNonce: 4n, status: AnchorStatus.SUBMITTED });
    await service.submit(id, root);
    expect(prepareAnchorTransaction).toHaveBeenCalledWith(root, 5n);
  });

  it('refuses inconsistent latest and pending RPC nonce observations', async () => {
    getWalletTransactionCount.mockImplementation(async (tag) => (tag === 'latest' ? 6n : 5n));
    await expect(service.submit(id, root)).rejects.toMatchObject({
      response: expect.objectContaining({ code: 'BLOCKCHAIN_WALLET_NONCE_GAP' }),
    });
    expect(broadcastSignedTransaction).not.toHaveBeenCalled();
  });

  it('fails closed if another backend holds the wallet lock', async () => {
    query.mockResolvedValueOnce([{ locked: false }]);
    await expect(service.submit(id, root)).rejects.toMatchObject({
      response: expect.objectContaining({ code: 'BLOCKCHAIN_WALLET_BUSY' }),
    });
    expect(prepareAnchorTransaction).not.toHaveBeenCalled();
    expect(broadcastSignedTransaction).not.toHaveBeenCalled();
  });

  it('does not reuse a confirmed nonce when the RPC history was reset', async () => {
    findFirst.mockResolvedValueOnce(null).mockResolvedValueOnce({ walletNonce: 8n });
    await expect(service.submit(id, root)).rejects.toMatchObject({
      response: expect.objectContaining({ code: 'BLOCKCHAIN_WALLET_HISTORY_CHANGED' }),
    });
    expect(broadcastSignedTransaction).not.toHaveBeenCalled();
  });

  it('never broadcasts if persisting the signed transaction fails', async () => {
    update.mockRejectedValueOnce(new Error('DB unavailable'));
    await expect(service.submit(id, root)).rejects.toMatchObject({
      response: expect.objectContaining({ code: 'ANCHOR_PREPARATION_FAILED' }),
    });
    expect(broadcastSignedTransaction).not.toHaveBeenCalled();
    expect(updateMany).toHaveBeenCalledWith(
      expect.objectContaining({ where: { id, status: AnchorStatus.PENDING, txHash: null } }),
    );
  });

  it('keeps ambiguous RPC submission SUBMITTED with the durable hash', async () => {
    broadcastSignedTransaction.mockRejectedValueOnce(new Error('RPC timed out after accepting tx'));
    const result = await service.submit(id, root);
    expect(result).toMatchObject({
      status: AnchorStatus.SUBMITTED,
      txHash,
      failureCode: 'ANCHOR_BROADCAST_UNCERTAIN',
    });
    expect(updateMany).not.toHaveBeenCalledWith(
      expect.objectContaining({ data: expect.objectContaining({ status: AnchorStatus.FAILED }) }),
    );
  });

  it('distinguishes a lost database acknowledgement from a failed RPC broadcast', async () => {
    updateMany.mockRejectedValueOnce(new Error('database unavailable after RPC success'));
    const result = await service.submit(id, root);
    expect(result).toMatchObject({
      status: AnchorStatus.SUBMITTED,
      txHash,
      failureCode: 'ANCHOR_BROADCAST_ACK_PERSIST_FAILED',
    });
    expect(broadcastSignedTransaction).toHaveBeenCalledTimes(1);
    expect(prepareAnchorTransaction).toHaveBeenCalledTimes(1);
    expect(result).toHaveProperty('signedTransaction', '0x1234');
  });

  it('reports insufficient funds without exposing provider secrets or dropping the durable hash', async () => {
    const warning = jest.spyOn(Logger.prototype, 'warn').mockImplementation(() => undefined);
    const secret = 'private-key-and-credential-bearing-rpc-url';
    broadcastSignedTransaction.mockRejectedValueOnce(
      Object.assign(new Error(secret), { code: 'INSUFFICIENT_FUNDS', payload: secret }),
    );
    try {
      const result = await service.submit(id, root);
      expect(result).toMatchObject({
        txHash,
        status: AnchorStatus.SUBMITTED,
        failureCode: 'BLOCKCHAIN_INSUFFICIENT_FUNDS',
      });
      expect(result.errorMessage).not.toContain(secret);
      expect(JSON.stringify(warning.mock.calls)).not.toContain(secret);
      expect(warning).toHaveBeenCalledWith(
        expect.stringContaining('BLOCKCHAIN_INSUFFICIENT_FUNDS'),
      );
      expect(updateMany).toHaveBeenLastCalledWith(
        expect.objectContaining({
          data: expect.objectContaining({ failureCode: 'BLOCKCHAIN_INSUFFICIENT_FUNDS' }),
        }),
      );
    } finally {
      warning.mockRestore();
    }
  });

  it('classifies wrapped RPC fee rejections without logging the provider payload', async () => {
    const warning = jest.spyOn(Logger.prototype, 'warn').mockImplementation(() => undefined);
    const secret = 'secret-raw-payload-and-rpc-credentials';
    broadcastSignedTransaction.mockRejectedValueOnce({
      code: 'UNKNOWN_ERROR',
      info: { error: { message: `transaction underpriced ${secret}` } },
      payload: secret,
    });
    try {
      const result = await service.submit(id, root);
      expect(result).toMatchObject({
        status: AnchorStatus.SUBMITTED,
        txHash,
        failureCode: 'BLOCKCHAIN_TRANSACTION_UNDERPRICED',
      });
      expect(JSON.stringify(warning.mock.calls)).not.toContain(secret);
      expect(result.errorMessage).not.toContain(secret);
    } finally {
      warning.mockRestore();
    }
  });

  it('preserves a safe preparation error code and never broadcasts on insufficient funds', async () => {
    prepareAnchorTransaction.mockRejectedValueOnce(
      Object.assign(new Error('sensitive RPC details'), { code: 'INSUFFICIENT_FUNDS' }),
    );
    await expect(service.submit(id, root)).rejects.toMatchObject({
      response: expect.objectContaining({ code: 'BLOCKCHAIN_INSUFFICIENT_FUNDS' }),
    });
    expect(updateMany).toHaveBeenLastCalledWith(
      expect.objectContaining({
        data: expect.objectContaining({
          status: AnchorStatus.FAILED,
          failureCode: 'BLOCKCHAIN_INSUFFICIENT_FUNDS',
        }),
      }),
    );
    expect(broadcastSignedTransaction).not.toHaveBeenCalled();
  });

  it('does not prepare a second transaction for an already-submitted batch', async () => {
    findUniqueOrThrow.mockResolvedValueOnce({ id, status: AnchorStatus.SUBMITTED, txHash });
    await expect(service.submit(id, root)).rejects.toMatchObject({
      response: expect.objectContaining({ code: 'ANCHOR_SUBMISSION_STATE_CHANGED' }),
    });
    expect(broadcastSignedTransaction).not.toHaveBeenCalled();
  });

  it('starts at RPC nonce zero after reset instead of importing unscoped/previous-run nonce two', async () => {
    getWalletTransactionCount.mockResolvedValue(0n);
    findFirst.mockImplementation(async ({ where }: { where: { chainInstanceId?: string } }) =>
      where.chainInstanceId === identity.chainInstanceId
        ? null
        : { walletNonce: 2n, status: AnchorStatus.SUBMITTED },
    );
    await service.submit(id, root);
    expect(prepareAnchorTransaction).toHaveBeenCalledWith(root, 0n);
    expect(findFirst).toHaveBeenCalledWith(
      expect.objectContaining({
        where: expect.objectContaining({ chainInstanceId: identity.chainInstanceId }),
      }),
    );
  });

  it('rejects a reservation from a previous local instance before preparing any transaction', async () => {
    findUniqueOrThrow.mockResolvedValueOnce({
      id,
      status: AnchorStatus.PENDING,
      txHash: null,
      chainInstanceId: `0x${'d'.repeat(64)}`,
    });
    await expect(service.submit(id, root)).rejects.toMatchObject({
      response: expect.objectContaining({ code: 'BLOCKCHAIN_LOCAL_INSTANCE_CHANGED' }),
    });
    expect(prepareAnchorTransaction).not.toHaveBeenCalled();
    expect(broadcastSignedTransaction).not.toHaveBeenCalled();
  });

  it('does not commit or broadcast if Hardhat resets while the transaction is being prepared', async () => {
    prepareAnchorTransaction.mockResolvedValueOnce({
      ...identity,
      chainInstanceId: `0x${'d'.repeat(64)}`,
      walletNonce: 0n,
      txHash,
      signedTransaction: '0x1234',
    });
    await expect(service.submit(id, root)).rejects.toMatchObject({
      response: expect.objectContaining({ code: 'BLOCKCHAIN_LOCAL_INSTANCE_CHANGED' }),
    });
    expect(update).not.toHaveBeenCalled();
    expect(broadcastSignedTransaction).not.toHaveBeenCalled();
  });
});
