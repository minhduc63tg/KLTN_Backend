import { jest } from '@jest/globals';
import { ethers } from 'ethers';
import { Logger } from '@nestjs/common';
import { BlockchainService } from './blockchain.service.js';

describe('Hardhat run/reset isolation', () => {
  const oldId = `0x${'a'.repeat(64)}`;
  const newId = `0x${'b'.repeat(64)}`;
  const registry = '0x0000000000000000000000000000000000000010';
  const wallet = new ethers.Wallet(`0x${'11'.repeat(32)}`);
  let currentId = newId;
  const send = jest.fn();
  const broadcast = jest.fn();
  const getReceipt = jest.fn();
  function service(chain = 31337n) {
    return Object.assign(Object.create(BlockchainService.prototype), {
      logger: new Logger('LocalChainTest'),
      provider: {
        getNetwork: async () => ({ chainId: chain }),
        send,
        broadcastTransaction: broadcast,
        getTransactionReceipt: getReceipt,
      },
      wallet,
      contract: {},
      contractAddress: registry,
      expectedChainId: chain,
      networkKey: 'local',
      deploymentId: 'test',
      requiredConfirmations: 1,
      chainInstanceId: null,
      observedChainId: null,
    }) as BlockchainService;
  }
  beforeEach(() => {
    jest.clearAllMocks();
    currentId = newId;
    send.mockImplementation(async (method: string) => {
      if (method === 'hardhat_metadata') return { instanceId: currentId, chainId: 31337 };
      if (method === 'eth_getTransactionCount') return '0x0';
      throw new Error('Unexpected RPC method.');
    });
    broadcast.mockImplementation(async (payload: string) => ({ hash: ethers.keccak256(payload) }));
  });

  it('refreshes the runtime identity even when chain ID and registry address are reused', async () => {
    const blockchain = service();
    await expect(blockchain.getDeploymentMetadata()).resolves.toMatchObject({
      chainInstanceId: newId,
    });
    expect(
      blockchain.isCurrentDeployment({
        chainId: 31337n,
        contractAddress: registry,
        chainInstanceId: oldId,
      }),
    ).toBe(false);
    expect(
      blockchain.isCurrentDeployment({
        chainId: 31337n,
        contractAddress: registry,
        chainInstanceId: newId,
      }),
    ).toBe(true);
    currentId = oldId;
    await blockchain.refreshRuntimeIdentity();
    expect(blockchain.getConfiguredIdentity().chainInstanceId).toBe(oldId);
    expect(
      blockchain.isCurrentDeployment({
        chainId: 31337n,
        contractAddress: registry,
        chainInstanceId: newId,
      }),
    ).toBe(false);
  });

  it('never assumes unidentified legacy history belongs to the current run', async () => {
    const blockchain = service();
    await blockchain.refreshRuntimeIdentity();
    expect(
      blockchain.isCurrentDeployment({
        chainId: 31337n,
        contractAddress: registry,
        chainInstanceId: null,
      }),
    ).toBe(false);
    expect(blockchain.isCurrentDeployment({ chainId: null, contractAddress: null })).toBe(false);
  });

  it('fails closed when Hardhat metadata is unavailable or malformed', async () => {
    send.mockResolvedValueOnce({ instanceId: 'invalid', chainId: 31337 });
    await expect(service().getDeploymentMetadata()).rejects.toMatchObject({
      response: expect.objectContaining({ code: 'BLOCKCHAIN_LOCAL_INSTANCE_UNAVAILABLE' }),
    });
    expect(broadcast).not.toHaveBeenCalled();
  });

  it('does not require Hardhat-specific RPC methods on public chains', async () => {
    await expect(service(80002n).getDeploymentMetadata()).resolves.toMatchObject({
      chainInstanceId: null,
    });
    expect(send).not.toHaveBeenCalled();
  });

  it('uses the observed chain when no explicit chain ID is configured', async () => {
    const blockchain = service(80002n);
    Object.assign(blockchain, { expectedChainId: null });
    await blockchain.refreshRuntimeIdentity();
    expect(blockchain.getConfiguredIdentity().chainId).toBe(80002n);
    expect(blockchain.isCurrentDeployment({ chainId: 80002n, contractAddress: registry })).toBe(
      true,
    );
    expect(blockchain.isCurrentDeployment({ chainId: 31337n, contractAddress: registry })).toBe(
      false,
    );
  });

  it('refuses same-hash replay across node resets, but allows it within the same run', async () => {
    const blockchain = service();
    const raw = await wallet.signTransaction({
      chainId: 31337,
      to: registry,
      nonce: 0,
      gasLimit: 100_000,
      gasPrice: 1,
    });
    const hash = ethers.keccak256(raw);
    await expect(blockchain.broadcastSignedTransaction(raw, hash, oldId)).rejects.toMatchObject({
      response: expect.objectContaining({ code: 'BLOCKCHAIN_LOCAL_INSTANCE_CHANGED' }),
    });
    await expect(blockchain.broadcastSignedTransaction(raw, hash, null)).rejects.toMatchObject({
      response: expect.objectContaining({ code: 'BLOCKCHAIN_LOCAL_INSTANCE_CHANGED' }),
    });
    expect(broadcast).not.toHaveBeenCalled();
    await expect(blockchain.broadcastSignedTransaction(raw, hash, newId)).resolves.toBeUndefined();
    expect(broadcast).toHaveBeenCalledWith(raw);
  });

  it('does not verify historical receipts using the new local instance', async () => {
    const blockchain = service();
    await expect(
      blockchain.getAnchoredBatch(`0x${'c'.repeat(64)}`, {
        chainId: 31337n,
        chainInstanceId: oldId,
        contractAddress: registry,
      }),
    ).rejects.toMatchObject({ code: 'DEPLOYMENT_MISMATCH' });
    expect(getReceipt).not.toHaveBeenCalled();
  });
});
