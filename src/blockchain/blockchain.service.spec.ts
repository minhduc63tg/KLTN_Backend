import { jest } from '@jest/globals';
import { BlockchainService } from './blockchain.service.js';

describe('BlockchainService', () => {
  const contractAddress = '0x0000000000000000000000000000000000000010';
  const executor = '0x0000000000000000000000000000000000000001';
  const txHash = `0x${'a'.repeat(64)}`;
  const merkleRoot = `0x${'b'.repeat(64)}`;
  const blockHash = `0x${'c'.repeat(64)}`;
  const getTransactionReceipt = jest.fn();
  const getTransaction = jest.fn();
  const getLogs = jest.fn();
  const getBlock = jest.fn();
  const getBlockNumber = jest.fn();
  const getNetwork = jest.fn();
  const getCode = jest.fn();
  const getBalance = jest.fn();
  const getBatchCount = jest.fn();
  const getEvent = jest.fn();
  const parseLog = jest.fn();
  const getBatch = jest.fn();
  const anchorBatch = jest.fn();
  const wait = jest.fn();
  const service = Object.create(BlockchainService.prototype) as BlockchainService;

  beforeAll(() => {
    Object.defineProperties(service, {
      provider: {
        value: {
          getTransactionReceipt,
          getTransaction,
          getLogs,
          getBlock,
          getBlockNumber,
          getNetwork,
          getCode,
          getBalance,
        },
      },
      wallet: { value: { address: executor } },
      contract: { value: { anchorBatch, getBatch, getBatchCount } },
      contractAddress: { value: contractAddress },
      registryInterface: { value: { getEvent, parseLog } },
      networkKey: { value: 'polygon-amoy' },
      deploymentId: { value: 'contract-registry-v1' },
      deploymentBlock: { value: 12 },
      logBlockRange: { value: 1_000 },
      expectedChainId: { value: 80002n },
      requiredConfirmations: { value: 3 },
    });
  });

  beforeEach(() => {
    jest.clearAllMocks();
    getNetwork.mockResolvedValue({ chainId: 80002n });
    getCode.mockResolvedValue('0x6000');
    getBalance.mockResolvedValue(1_000_000_000_000_000_000n);
    getBatchCount.mockResolvedValue(0n);
    getEvent.mockReturnValue({ topicHash: `0x${'d'.repeat(64)}` });
    getLogs.mockResolvedValue([{ transactionHash: txHash, blockNumber: 100 }]);
    getTransaction.mockResolvedValue({ nonce: 9 });
    getBlock.mockResolvedValue({ timestamp: 1_789_142_400 });
    getBlockNumber.mockResolvedValue(102);
    getTransactionReceipt.mockResolvedValue({
      hash: txHash,
      status: 1,
      blockNumber: 100,
      blockHash,
      gasUsed: 12345n,
      logs: [{ address: contractAddress, data: '0x', topics: [] }],
    });
    parseLog.mockReturnValue({
      name: 'BatchAnchored',
      args: [7n, merkleRoot, 1_789_142_400n, executor],
    });
    getBatch.mockResolvedValue([merkleRoot, 1_789_142_400n, executor]);
    anchorBatch.mockResolvedValue({ hash: txHash, nonce: 9, wait });
  });

  it('does not send to a registry address with no deployed code', async () => {
    getCode.mockResolvedValue('0x');
    await expect(service.broadcastAnchorBatch(merkleRoot)).rejects.toMatchObject({
      response: expect.objectContaining({ code: 'BLOCKCHAIN_REGISTRY_NOT_DEPLOYED' }),
    });
    expect(anchorBatch).not.toHaveBeenCalled();
  });

  it('does not send an anchor from a wallet with no gas funds', async () => {
    getBalance.mockResolvedValue(0n);
    await expect(service.broadcastAnchorBatch(merkleRoot)).rejects.toMatchObject({
      response: expect.objectContaining({ code: 'BLOCKCHAIN_INSUFFICIENT_FUNDS' }),
    });
    expect(anchorBatch).not.toHaveBeenCalled();
  });

  it('does not send when the RPC reports a different chain', async () => {
    getNetwork.mockResolvedValue({ chainId: 1n });
    await expect(service.broadcastAnchorBatch(merkleRoot)).rejects.toMatchObject({
      response: expect.objectContaining({ code: 'BLOCKCHAIN_CHAIN_ID_MISMATCH' }),
    });
    expect(anchorBatch).not.toHaveBeenCalled();
  });

  it('checks confirmation depth again instead of trusting saved CONFIRMED status', async () => {
    getBlockNumber.mockResolvedValue(100);
    await expect(
      service.getAnchoredBatch(txHash, {
        chainId: 80002n,
        contractAddress,
        requiredConfirmations: 3,
      }),
    ).rejects.toMatchObject({ code: 'PENDING_CONFIRMATIONS' });
  });

  it('broadcasts and returns txHash/nonce without waiting for a receipt', async () => {
    const result = await service.broadcastAnchorBatch(merkleRoot);

    expect(anchorBatch).toHaveBeenCalledWith(merkleRoot);
    expect(wait).not.toHaveBeenCalled();
    expect(result).toEqual(
      expect.objectContaining({
        txHash,
        walletNonce: 9n,
        chainId: 80002n,
        networkKey: 'polygon-amoy',
        contractAddress,
        deploymentId: 'contract-registry-v1',
        executorAddress: executor,
        requiredConfirmations: 3,
      }),
    );
  });

  it('recovers a mined anchor transaction by Merkle root and executor', async () => {
    await expect(service.findAnchorTransactionByMerkleRoot(merkleRoot)).resolves.toEqual({
      txHash,
      walletNonce: 9n,
      broadcastAt: new Date('2026-09-11T16:00:00.000Z'),
      networkKey: 'polygon-amoy',
      chainId: 80002n,
      contractAddress,
      deploymentId: 'contract-registry-v1',
      executorAddress: executor,
      requiredConfirmations: 3,
      blockNumber: 100n,
      blockHash,
      gasUsed: 12345n,
      onChainBatchId: 7n,
    });
    expect(getLogs).toHaveBeenCalledWith({
      address: contractAddress,
      fromBlock: 12,
      toBlock: 102,
      topics: [`0x${'d'.repeat(64)}`, null, merkleRoot, `0x${'0'.repeat(24)}${executor.slice(2)}`],
    });
  });

  it('returns null when no matching anchor event exists', async () => {
    getLogs.mockResolvedValue([]);

    await expect(service.findAnchorTransactionByMerkleRoot(merkleRoot)).resolves.toBeNull();
    expect(getTransactionReceipt).not.toHaveBeenCalled();
  });

  it('loads the emitted batch ID and verifies it against contract storage', async () => {
    await expect(service.getAnchoredBatch(txHash)).resolves.toEqual({
      batchId: 7n,
      merkleRoot,
      timestamp: 1_789_142_400n,
      executor,
    });
    expect(getTransactionReceipt).toHaveBeenCalledWith(txHash);
    expect(getBatch).toHaveBeenCalledWith(7n);
  });

  it('keeps a mined transaction pending until confirmation depth is reached', async () => {
    getBlockNumber.mockResolvedValue(101);

    const pending = await service.observeAnchorTransaction(txHash, {
      chainId: 80002n,
      contractAddress,
      executorAddress: executor,
      merkleRoot,
      requiredConfirmations: 3,
    });
    expect(pending).toEqual(
      expect.objectContaining({
        state: 'PENDING',
        confirmations: 2,
        blockNumber: 100n,
        blockHash,
        gasUsed: 12345n,
      }),
    );

    getBlockNumber.mockResolvedValue(102);
    const confirmed = await service.observeAnchorTransaction(txHash, {
      chainId: 80002n,
      contractAddress,
      executorAddress: executor,
      merkleRoot,
      requiredConfirmations: 3,
    });
    expect(confirmed.state).toBe('CONFIRMED');
    expect(confirmed.anchoredBatch?.batchId).toBe(7n);
  });

  it('returns pending when the transaction has not been mined', async () => {
    getTransactionReceipt.mockResolvedValue(null);

    await expect(
      service.observeAnchorTransaction(txHash, {
        chainId: 80002n,
        contractAddress,
        executorAddress: executor,
        merkleRoot,
        requiredConfirmations: 3,
      }),
    ).resolves.toEqual(expect.objectContaining({ state: 'PENDING', confirmations: 0 }));
    expect(getBlockNumber).not.toHaveBeenCalled();
  });

  it('returns a terminal failure for a reverted transaction', async () => {
    getTransactionReceipt.mockResolvedValue({
      status: 0,
      blockNumber: 100,
      blockHash,
      gasUsed: 123n,
      logs: [],
    });

    const result = await service.observeAnchorTransaction(txHash, {
      chainId: 80002n,
      contractAddress,
      executorAddress: executor,
      merkleRoot,
      requiredConfirmations: 1,
    });
    expect(result).toEqual(
      expect.objectContaining({
        state: 'FAILED',
        failureCode: 'ANCHOR_TRANSACTION_REVERTED',
      }),
    );
  });

  it('distinguishes missing transactions from reverted transactions during verification', async () => {
    await expect(service.getAnchoredBatch('not-a-transaction')).resolves.toBeNull();
    expect(getTransactionReceipt).not.toHaveBeenCalled();

    getTransactionReceipt.mockResolvedValueOnce(null);
    await expect(service.getAnchoredBatch(txHash)).resolves.toBeNull();

    getTransactionReceipt.mockResolvedValueOnce({ status: 0, logs: [] });
    await expect(service.getAnchoredBatch(txHash)).rejects.toMatchObject({
      code: 'TRANSACTION_REVERTED',
    });
  });

  it('rejects receipts without a ContractRegistry BatchAnchored event', async () => {
    getTransactionReceipt.mockResolvedValue({
      status: 1,
      logs: [
        {
          address: '0x0000000000000000000000000000000000000020',
          data: '0x',
          topics: [],
        },
      ],
    });

    await expect(service.getAnchoredBatch(txHash)).rejects.toMatchObject({
      code: 'EVIDENCE_MISMATCH',
    });
    expect(parseLog).not.toHaveBeenCalled();
    expect(getBatch).not.toHaveBeenCalled();
  });

  it('rejects a contract batch that differs from its emitted event', async () => {
    getBatch.mockResolvedValue([`0x${'d'.repeat(64)}`, 1_789_142_400n, executor]);

    await expect(service.getAnchoredBatch(txHash)).rejects.toThrow(
      'Blockchain batch storage does not match its anchor event.',
    );
  });

  it('refuses to observe a batch through an RPC connected to a different chain', async () => {
    await expect(
      service.observeAnchorTransaction(txHash, {
        chainId: 1n,
        contractAddress,
        executorAddress: executor,
        merkleRoot,
        requiredConfirmations: 1,
      }),
    ).rejects.toThrow('this batch belongs to chain 1');
  });
});
