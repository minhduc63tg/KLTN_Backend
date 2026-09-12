import { NotFoundException, ServiceUnavailableException } from '@nestjs/common';
import { jest } from '@jest/globals';
import { PrismaService } from '../database/prisma.service.js';
import { AnchorStatus } from '../generated/prisma/enums.js';
import { BlockchainService } from './blockchain.service.js';
import { MerkleService } from './merkle.service.js';
import { VerificationService } from './verification.service.js';

describe('VerificationService', () => {
  const ownerId = '99531505-b049-4b54-b4b8-92e51f8d19a3';
  const contractId = 'a5e53598-ce1c-47b4-9f28-19c7d14d2a55';
  const contractVersionId = '723c9c97-c97d-4b8f-8a38-9d9365b21bc7';
  const anchorBatchId = 'e701114f-efde-4834-8981-0a638d7fe2fb';
  const fileHash = `0x${'a'.repeat(64)}`;
  const txHash = `0x${'b'.repeat(64)}`;
  const executor = '0x0000000000000000000000000000000000000001';

  const contractVersionFindFirst = jest.fn();
  const anchorItemFindFirst = jest.fn();
  const getAnchoredBatch = jest.fn();
  const prisma = {
    contractVersion: { findFirst: contractVersionFindFirst },
    anchorItem: { findFirst: anchorItemFindFirst },
  } as unknown as PrismaService;
  const blockchainService = { getAnchoredBatch } as unknown as BlockchainService;
  const service = new VerificationService(prisma, new MerkleService(), blockchainService);

  beforeEach(() => {
    jest.clearAllMocks();
    contractVersionFindFirst.mockResolvedValue({
      id: contractVersionId,
      contractId,
      fileHash,
    });
    anchorItemFindFirst.mockResolvedValue({
      leafHash: fileHash,
      merkleProof: [],
      batch: { id: anchorBatchId, merkleRoot: fileHash, txHash },
    });
    getAnchoredBatch.mockResolvedValue({
      batchId: 7n,
      merkleRoot: fileHash,
      timestamp: 1_789_142_400n,
      executor,
    });
  });

  it('verifies the frozen version across the database, Merkle proof, and blockchain', async () => {
    const result = await service.verifyContractVersion(contractVersionId, ownerId);

    expect(contractVersionFindFirst).toHaveBeenCalledWith({
      where: {
        id: contractVersionId,
        contract: { createdBy: ownerId, signingVersionId: contractVersionId },
      },
      select: { id: true, contractId: true, fileHash: true },
    });
    expect(anchorItemFindFirst).toHaveBeenCalledWith(
      expect.objectContaining({
        where: {
          contractVersionId,
          batch: { status: AnchorStatus.CONFIRMED },
        },
      }),
    );
    expect(getAnchoredBatch).toHaveBeenCalledWith(txHash);
    expect(result).toEqual({
      verified: true,
      contractId,
      contractVersionId,
      anchorBatchId,
      fileHash,
      merkleRoot: fileHash,
      txHash,
      chainBatchId: '7',
      chainTimestamp: '1789142400',
      executor,
      checks: {
        fileHashMatchesAnchor: true,
        merkleProofValid: true,
        transactionConfirmed: true,
        onChainRootMatches: true,
      },
    });
  });

  it('does not expose versions outside the owner frozen signing relation', async () => {
    contractVersionFindFirst.mockResolvedValue(null);

    await expect(service.verifyContractVersion(contractVersionId, ownerId)).rejects.toBeInstanceOf(
      NotFoundException,
    );
    expect(anchorItemFindFirst).not.toHaveBeenCalled();
    expect(getAnchoredBatch).not.toHaveBeenCalled();
  });

  it('rejects a frozen version without a confirmed anchor', async () => {
    anchorItemFindFirst.mockResolvedValue(null);

    await expect(service.verifyContractVersion(contractVersionId, ownerId)).rejects.toMatchObject({
      response: expect.objectContaining({ code: 'CONTRACT_VERSION_ANCHOR_NOT_FOUND' }),
    });
    expect(getAnchoredBatch).not.toHaveBeenCalled();
  });

  it('returns an invalid result for a malformed stored proof', async () => {
    anchorItemFindFirst.mockResolvedValue({
      leafHash: fileHash,
      merkleProof: [{ hash: fileHash, position: 'above' }],
      batch: { id: anchorBatchId, merkleRoot: fileHash, txHash },
    });

    const result = await service.verifyContractVersion(contractVersionId, ownerId);

    expect(result.verified).toBe(false);
    expect(result.checks.merkleProofValid).toBe(false);
  });

  it('returns an invalid result when the transaction has no matching anchor event', async () => {
    getAnchoredBatch.mockResolvedValue(null);

    const result = await service.verifyContractVersion(contractVersionId, ownerId);

    expect(result.verified).toBe(false);
    expect(result.chainBatchId).toBeNull();
    expect(result.checks.transactionConfirmed).toBe(false);
    expect(result.checks.onChainRootMatches).toBe(false);
  });

  it('returns an invalid result when the root stored on-chain is different', async () => {
    getAnchoredBatch.mockResolvedValue({
      batchId: 7n,
      merkleRoot: `0x${'c'.repeat(64)}`,
      timestamp: 1_789_142_400n,
      executor,
    });

    const result = await service.verifyContractVersion(contractVersionId, ownerId);

    expect(result.verified).toBe(false);
    expect(result.checks.transactionConfirmed).toBe(true);
    expect(result.checks.onChainRootMatches).toBe(false);
  });

  it('reports blockchain RPC failures separately from invalid documents', async () => {
    getAnchoredBatch.mockRejectedValue(new Error('RPC unavailable'));

    await expect(service.verifyContractVersion(contractVersionId, ownerId)).rejects.toBeInstanceOf(
      ServiceUnavailableException,
    );
  });
});
