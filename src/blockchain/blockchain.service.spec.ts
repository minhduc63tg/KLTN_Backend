import { jest } from '@jest/globals';
import { BlockchainService } from './blockchain.service.js';

describe('BlockchainService', () => {
  const contractAddress = '0x0000000000000000000000000000000000000010';
  const executor = '0x0000000000000000000000000000000000000001';
  const txHash = `0x${'a'.repeat(64)}`;
  const merkleRoot = `0x${'b'.repeat(64)}`;
  const getTransactionReceipt = jest.fn();
  const parseLog = jest.fn();
  const getBatch = jest.fn();
  const service = Object.create(BlockchainService.prototype) as BlockchainService;

  beforeAll(() => {
    Object.defineProperties(service, {
      provider: { value: { getTransactionReceipt } },
      contract: { value: { interface: { parseLog }, getBatch } },
      contractAddress: { value: contractAddress },
    });
  });

  beforeEach(() => {
    jest.clearAllMocks();
    getTransactionReceipt.mockResolvedValue({
      status: 1,
      logs: [{ address: contractAddress, data: '0x', topics: [] }],
    });
    parseLog.mockReturnValue({
      name: 'BatchAnchored',
      args: [7n, merkleRoot, 1_789_142_400n, executor],
    });
    getBatch.mockResolvedValue([merkleRoot, 1_789_142_400n, executor]);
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

  it('returns null for malformed, missing, or failed transactions', async () => {
    await expect(service.getAnchoredBatch('not-a-transaction')).resolves.toBeNull();
    expect(getTransactionReceipt).not.toHaveBeenCalled();

    getTransactionReceipt.mockResolvedValueOnce(null);
    await expect(service.getAnchoredBatch(txHash)).resolves.toBeNull();

    getTransactionReceipt.mockResolvedValueOnce({ status: 0, logs: [] });
    await expect(service.getAnchoredBatch(txHash)).resolves.toBeNull();
  });

  it('ignores receipts without a ContractRegistry BatchAnchored event', async () => {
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

    await expect(service.getAnchoredBatch(txHash)).resolves.toBeNull();
    expect(parseLog).not.toHaveBeenCalled();
    expect(getBatch).not.toHaveBeenCalled();
  });

  it('rejects a contract batch that differs from its emitted event', async () => {
    getBatch.mockResolvedValue([`0x${'c'.repeat(64)}`, 1_789_142_400n, executor]);

    await expect(service.getAnchoredBatch(txHash)).rejects.toThrow(
      'Blockchain batch storage does not match its anchor event.',
    );
  });
});
