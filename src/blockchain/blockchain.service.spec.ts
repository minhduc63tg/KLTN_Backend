import { jest } from '@jest/globals';
import { ethers } from 'ethers';
import { Logger } from '@nestjs/common';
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
  const getFeeData = jest.fn();
  const getCode = jest.fn();
  const getBalance = jest.fn();
  const getBatchCount = jest.fn();
  const getEvent = jest.fn();
  const parseLog = jest.fn();
  const getBatch = jest.fn();
  const anchorBatch = jest.fn();
  const populateTransaction = jest.fn();
  const signTransaction = jest.fn();
  const send = jest.fn();
  const wait = jest.fn();
  const service = Object.create(BlockchainService.prototype) as BlockchainService;

  beforeAll(() => {
    Object.defineProperties(service, {
      logger: { value: new Logger('BlockchainServiceTest') },
      provider: {
        value: {
          getTransactionReceipt,
          getTransaction,
          getLogs,
          getBlock,
          getBlockNumber,
          getNetwork,
          getFeeData,
          getCode,
          getBalance,
          send,
        },
      },
      wallet: { value: { address: executor, populateTransaction, signTransaction } },
      contract: { value: { anchorBatch, getBatch, getBatchCount } },
      contractAddress: { value: contractAddress },
      registryInterface: { value: { getEvent, parseLog, encodeFunctionData: () => '0x1234' } },
      configService: { value: { get: () => undefined } },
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
    getFeeData.mockResolvedValue({
      gasPrice: 30_000_000_000n,
      maxPriorityFeePerGas: 30_000_000_000n,
    });
    jest.spyOn(globalThis, 'fetch').mockResolvedValue({
      ok: true,
      json: async () => ({
        standard: { maxPriorityFee: 25, maxFee: 25.000000094 },
      }),
    } as Response);
    getCode.mockResolvedValue('0x6000');
    getBalance.mockResolvedValue(1_000_000_000_000_000_000n);
    getBatchCount.mockResolvedValue(0n);
    getEvent.mockReturnValue({ topicHash: `0x${'d'.repeat(64)}` });
    getLogs.mockResolvedValue([{ transactionHash: txHash, blockNumber: 100 }]);
    getTransaction.mockResolvedValue({ nonce: 9 });
    getBlock.mockResolvedValue({ hash: blockHash, timestamp: 1_789_142_400, baseFeePerGas: 63n });
    populateTransaction.mockResolvedValue({
      nonce: 9,
      gasLimit: 100_000n,
      maxFeePerGas: 30_000_000_000n,
    });
    signTransaction.mockResolvedValue('0x1234');
    send.mockResolvedValue('0x9');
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

  afterEach(() => jest.restoreAllMocks());

  it('selects EIP-1559 fees from Gas Station without lowering the RPC priority recommendation', async () => {
    await service.prepareAnchorTransaction(merkleRoot, 9n);
    expect(populateTransaction).toHaveBeenCalledWith(
      expect.objectContaining({
        type: 2,
        maxPriorityFeePerGas: 30_000_000_000n,
        maxFeePerGas: 30_000_000_126n,
      }),
    );
  });

  it('uses Gas Station when ethers RPC data has fallen back to a 1 gwei tip, even with zero base fee', async () => {
    getBlock.mockResolvedValue({ baseFeePerGas: 0n });
    getFeeData.mockResolvedValue({ maxPriorityFeePerGas: 1_000_000_000n });
    await service.prepareAnchorTransaction(merkleRoot, 9n);
    expect(populateTransaction).toHaveBeenCalledWith(
      expect.objectContaining({
        type: 2,
        maxPriorityFeePerGas: 25_000_000_000n,
        maxFeePerGas: 25_000_000_094n,
      }),
    );
  });

  it.each(['timeout', 'malformed'])(
    'falls back to dynamic RPC fees if Gas Station is %s',
    async (failure) => {
      if (failure === 'timeout') jest.mocked(fetch).mockRejectedValue(new Error('timeout'));
      else
        jest.mocked(fetch).mockResolvedValue({
          ok: true,
          json: async () => ({
            standard: {
              maxPriorityFee: -1,
              maxFee: 0,
            },
          }),
        } as Response);
      getFeeData.mockResolvedValue({
        gasPrice: 32_000_000_063n,
        maxPriorityFeePerGas: 1_000_000_000n,
      });
      await service.prepareAnchorTransaction(merkleRoot, 9n);
      expect(populateTransaction).toHaveBeenCalledWith(
        expect.objectContaining({
          type: 2,
          maxPriorityFeePerGas: 32_000_000_000n,
          maxFeePerGas: 32_000_000_126n,
        }),
      );
    },
  );

  it('uses legacy fees only when the latest block has no EIP-1559 base fee', async () => {
    getBlock.mockResolvedValue({ baseFeePerGas: null });
    await service.prepareAnchorTransaction(merkleRoot, 9n);
    expect(populateTransaction).toHaveBeenCalledWith(
      expect.objectContaining({ type: 0, gasPrice: 30_000_000_000n }),
    );
    expect(fetch).not.toHaveBeenCalled();
  });

  it('does not send to a registry address with no deployed code', async () => {
    getCode.mockResolvedValue('0x');
    await expect(service.prepareAnchorTransaction(merkleRoot, 9n)).rejects.toMatchObject({
      response: expect.objectContaining({ code: 'BLOCKCHAIN_REGISTRY_NOT_DEPLOYED' }),
    });
    expect(anchorBatch).not.toHaveBeenCalled();
  });

  it('does not send an anchor from a wallet with no gas funds', async () => {
    getBalance.mockResolvedValue(0n);
    await expect(service.prepareAnchorTransaction(merkleRoot, 9n)).rejects.toMatchObject({
      response: expect.objectContaining({ code: 'BLOCKCHAIN_INSUFFICIENT_FUNDS' }),
    });
    expect(anchorBatch).not.toHaveBeenCalled();
  });

  it.each([
    { gasLimit: 100_000n, maxFeePerGas: 30_000_000_000n },
    { gasLimit: 100_000n, gasPrice: 30_000_000_000n },
  ])('rejects a nonzero balance below the maximum transaction cost (case %#)', async (fees) => {
    getBalance.mockResolvedValue(2_999_999_999_999_999n);
    populateTransaction.mockResolvedValue({ nonce: 9, ...fees });
    await expect(service.prepareAnchorTransaction(merkleRoot, 9n)).rejects.toMatchObject({
      response: expect.objectContaining({ code: 'BLOCKCHAIN_INSUFFICIENT_FUNDS' }),
    });
    expect(signTransaction).not.toHaveBeenCalled();
  });

  it('accepts a balance equal to the maximum fee', async () => {
    getBalance.mockResolvedValue(3_000_000_000_000_000n);
    await expect(service.prepareAnchorTransaction(merkleRoot, 9n)).resolves.toHaveProperty(
      'txHash',
    );
  });

  it('does not sign when the RPC cannot populate transaction fees', async () => {
    populateTransaction.mockResolvedValue({ nonce: 9, gasLimit: 100_000n });
    await expect(service.prepareAnchorTransaction(merkleRoot, 9n)).rejects.toMatchObject({
      response: expect.objectContaining({ code: 'BLOCKCHAIN_FEE_UNAVAILABLE' }),
    });
    expect(signTransaction).not.toHaveBeenCalled();
  });

  it('does not send when the RPC reports a different chain', async () => {
    getNetwork.mockResolvedValue({ chainId: 1n });
    await expect(service.prepareAnchorTransaction(merkleRoot, 9n)).rejects.toMatchObject({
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

  it('prepares a signed transaction with explicit nonce and deterministic hash without broadcasting', async () => {
    const result = await service.prepareAnchorTransaction(merkleRoot, 9n);
    expect(populateTransaction).toHaveBeenCalledWith(
      expect.objectContaining({ nonce: 9, to: contractAddress }),
    );
    expect(anchorBatch).not.toHaveBeenCalled();
    expect(wait).not.toHaveBeenCalled();
    expect(result).toEqual(
      expect.objectContaining({
        txHash: ethers.keccak256('0x1234'),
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
      chainInstanceId: null,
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

  it('does not misclassify a registry storage RPC failure as invalid anchor evidence', async () => {
    getBatch.mockRejectedValueOnce(new Error('RPC storage read timed out'));
    await expect(
      service.observeAnchorTransaction(txHash, {
        chainId: 80002n,
        contractAddress,
        executorAddress: executor,
        merkleRoot,
        requiredConfirmations: 1,
      }),
    ).rejects.toThrow('RPC storage read timed out');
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

    getTransactionReceipt.mockResolvedValueOnce({
      status: 0,
      logs: [],
      blockNumber: 100,
      blockHash,
    });
    await expect(service.getAnchoredBatch(txHash)).rejects.toMatchObject({
      code: 'TRANSACTION_REVERTED',
    });
  });

  it('rejects receipts without a ContractRegistry BatchAnchored event', async () => {
    getTransactionReceipt.mockResolvedValue({
      blockNumber: 100,
      blockHash,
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

  it('does not accept a receipt whose block hash is no longer canonical', async () => {
    getBlock.mockResolvedValue({ hash: `0x${'d'.repeat(64)}` });
    await expect(
      service.observeAnchorTransaction(txHash, {
        chainId: 80002n,
        contractAddress,
        executorAddress: executor,
        merkleRoot,
        requiredConfirmations: 1,
      }),
    ).resolves.toMatchObject({ state: 'PENDING', confirmations: 0 });
    await expect(service.getAnchoredBatch(txHash)).rejects.toMatchObject({
      code: 'PENDING_CONFIRMATIONS',
    });
  });

  it('treats unavailable canonical blocks as RPC errors, not evidence of failure', async () => {
    getBlock.mockResolvedValue(null);
    await expect(service.getAnchoredBatch(txHash)).rejects.toThrow(
      'canonical receipt block is unavailable',
    );
  });

  it('reads nonce without using the short-lived provider transaction-count cache', async () => {
    await expect(service.getWalletTransactionCount('pending')).resolves.toBe(9n);
    expect(send).toHaveBeenCalledWith('eth_getTransactionCount', [executor, 'pending']);
  });

  it('only broadcasts the exact signed payload for the configured wallet, chain and registry', async () => {
    const testWallet = new ethers.Wallet(`0x${'11'.repeat(32)}`);
    const payload = await testWallet.signTransaction({
      chainId: 80002,
      to: contractAddress,
      nonce: 9,
      gasLimit: 100_000,
      gasPrice: 1,
      data: '0x1234',
    });
    const broadcast = jest.fn().mockResolvedValue({ hash: ethers.keccak256(payload) });
    const isolated = Object.create(BlockchainService.prototype) as BlockchainService;
    Object.defineProperty(isolated, 'provider', { value: { broadcastTransaction: broadcast } });
    Object.defineProperty(isolated, 'logger', { value: new Logger('BroadcastTest') });
    isolated.getDeploymentMetadata = async () => ({
      chainId: 80002n,
      contractAddress,
      executorAddress: testWallet.address,
      networkKey: 'test',
      deploymentId: 'test',
      requiredConfirmations: 1,
    });
    await expect(
      isolated.broadcastSignedTransaction(payload, ethers.keccak256(payload)),
    ).resolves.toBeUndefined();
    expect(broadcast).toHaveBeenCalledWith(payload);
    broadcast.mockClear();
    await expect(isolated.broadcastSignedTransaction(payload, txHash)).rejects.toThrow(
      'does not match',
    );
    expect(broadcast).not.toHaveBeenCalled();
    const wrongChain = await testWallet.signTransaction({
      chainId: 1,
      to: contractAddress,
      nonce: 9,
      gasLimit: 100_000,
      gasPrice: 1,
    });
    await expect(
      isolated.broadcastSignedTransaction(wrongChain, ethers.keccak256(wrongChain)),
    ).rejects.toThrow('does not match');
    expect(broadcast).not.toHaveBeenCalled();
  });

  it('finds a mined nonce replacement even when the RPC ignores transaction prefetching', async () => {
    getBlockNumber.mockResolvedValue(100);
    getBlock.mockImplementation(async (_height, prefetch) =>
      prefetch
        ? {
            transactions: [txHash],
            getPrefetchedTransaction: () => {
              throw new Error('not prefetched');
            },
          }
        : { hash: blockHash },
    );
    getTransaction.mockResolvedValue({ hash: txHash, from: executor, nonce: 9 });
    await expect(service.findMinedTransactionByNonce(executor, 9n)).resolves.toBe(txHash);
    expect(getTransaction).toHaveBeenCalledWith(txHash);
  });
});
