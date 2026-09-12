import { ConflictException, NotFoundException, ServiceUnavailableException } from '@nestjs/common';
import { jest } from '@jest/globals';
import { PrismaService } from '../database/prisma.service.js';
import { AnchorStatus, AnchoringStrategy, ContractStatus } from '../generated/prisma/enums.js';
import { AnchoringService } from './anchoring.service.js';
import { BlockchainService } from './blockchain.service.js';
import { MerkleService } from './merkle.service.js';

describe('AnchoringService', () => {
  const contractId = '8f631b66-c782-45c4-9740-b3efbf24a663';
  const ownerId = 'e4841dc0-f576-4108-b4ff-01e708aba399';
  const signingVersionId = '8d7c18fc-d60e-4488-bccb-eb5399e3fe1b';
  const batchId = '701f95e8-ec23-4e43-88ef-b0c0183ba651';
  const fileHash = `0x${'a'.repeat(64)}`;
  const txHash = `0x${'b'.repeat(64)}`;
  const now = new Date('2026-09-12T00:00:00.000Z');

  const contractFindFirst = jest.fn();
  const anchorItemFindFirst = jest.fn();
  const anchorBatchCreate = jest.fn();
  const anchorBatchUpdate = jest.fn();
  const transaction = jest.fn();
  const anchorBatch = jest.fn();

  const pendingBatch = {
    id: batchId,
    merkleRoot: fileHash,
    txHash: null,
    strategy: AnchoringStrategy.INDIVIDUAL,
    status: AnchorStatus.PENDING,
    itemCount: 1,
    gasUsed: null,
    blockNumber: null,
    createdAt: now,
    submittedAt: null,
    confirmedAt: null,
  };

  const prisma = {
    anchorBatch: { update: anchorBatchUpdate },
    $transaction: transaction,
  } as unknown as PrismaService;
  const blockchainService = { anchorBatch } as unknown as BlockchainService;
  const service = new AnchoringService(prisma, new MerkleService(), blockchainService);

  beforeEach(() => {
    jest.clearAllMocks();
    contractFindFirst.mockResolvedValue({
      id: contractId,
      status: ContractStatus.SIGNED,
      signingVersionId,
      signingVersion: { id: signingVersionId, contractId, fileHash },
    });
    anchorItemFindFirst.mockResolvedValue(null);
    anchorBatchCreate.mockResolvedValue(pendingBatch);
    transaction.mockImplementation(async (callback: (client: unknown) => Promise<unknown>) =>
      callback({
        contract: { findFirst: contractFindFirst },
        anchorItem: { findFirst: anchorItemFindFirst },
        anchorBatch: { create: anchorBatchCreate },
      }),
    );
    anchorBatch.mockResolvedValue({ txHash, blockNumber: 42, gasUsed: '12345' });
    anchorBatchUpdate.mockImplementation(async ({ data }: { data: Record<string, unknown> }) => ({
      ...pendingBatch,
      ...data,
    }));
  });

  it('anchors only the file hash of the owned frozen signing version', async () => {
    const result = await service.anchorContract(contractId, ownerId);

    expect(contractFindFirst).toHaveBeenCalledWith({
      where: { id: contractId, createdBy: ownerId },
      select: expect.objectContaining({ signingVersionId: true }),
    });
    expect(anchorBatchCreate).toHaveBeenCalledWith({
      data: {
        strategy: AnchoringStrategy.INDIVIDUAL,
        status: AnchorStatus.PENDING,
        itemCount: 1,
        merkleRoot: fileHash,
        items: {
          create: {
            contractVersionId: signingVersionId,
            leafHash: fileHash,
            merkleProof: [],
            position: 0,
          },
        },
      },
      select: expect.any(Object),
    });
    expect(anchorBatch).toHaveBeenCalledWith(fileHash);
    expect(result).toEqual(
      expect.objectContaining({
        id: batchId,
        contractVersionId: signingVersionId,
        merkleRoot: fileHash,
        status: AnchorStatus.CONFIRMED,
        txHash,
        blockNumber: '42',
        gasUsed: '12345',
      }),
    );
  });

  it('does not reveal whether a contract owned by another account exists', async () => {
    contractFindFirst.mockResolvedValue(null);

    await expect(service.anchorContract(contractId, ownerId)).rejects.toBeInstanceOf(
      NotFoundException,
    );
    expect(anchorBatchCreate).not.toHaveBeenCalled();
    expect(anchorBatch).not.toHaveBeenCalled();
  });

  it('rejects a contract before every signer has signed', async () => {
    contractFindFirst.mockResolvedValue({
      id: contractId,
      status: ContractStatus.PARTIALLY_SIGNED,
      signingVersionId,
      signingVersion: { id: signingVersionId, contractId, fileHash },
    });

    await expect(service.anchorContract(contractId, ownerId)).rejects.toMatchObject({
      response: expect.objectContaining({ code: 'CONTRACT_NOT_READY_FOR_ANCHOR' }),
    });
    expect(anchorBatchCreate).not.toHaveBeenCalled();
  });

  it('rejects a finalized contract without a frozen signing version', async () => {
    contractFindFirst.mockResolvedValue({
      id: contractId,
      status: ContractStatus.SIGNED,
      signingVersionId: null,
      signingVersion: null,
    });

    await expect(service.anchorContract(contractId, ownerId)).rejects.toBeInstanceOf(
      ConflictException,
    );
    expect(anchorBatchCreate).not.toHaveBeenCalled();
  });

  it('prevents anchoring an already confirmed frozen version again', async () => {
    anchorItemFindFirst.mockResolvedValue({ batch: { status: AnchorStatus.CONFIRMED } });

    await expect(service.anchorContract(contractId, ownerId)).rejects.toMatchObject({
      response: expect.objectContaining({ code: 'CONTRACT_VERSION_ALREADY_ANCHORED' }),
    });
    expect(anchorBatchCreate).not.toHaveBeenCalled();
    expect(anchorBatch).not.toHaveBeenCalled();
  });

  it('marks the reserved batch failed when blockchain submission fails', async () => {
    anchorBatch.mockRejectedValue(new Error('RPC unavailable'));

    await expect(service.anchorContract(contractId, ownerId)).rejects.toBeInstanceOf(
      ServiceUnavailableException,
    );
    expect(anchorBatchUpdate).toHaveBeenLastCalledWith({
      where: { id: batchId },
      data: {
        status: AnchorStatus.FAILED,
        errorMessage: 'RPC unavailable',
      },
      select: expect.any(Object),
    });
  });

  it('keeps a submitted batch reconcilable when confirmation persistence fails', async () => {
    anchorBatchUpdate
      .mockResolvedValueOnce({ ...pendingBatch, status: AnchorStatus.SUBMITTED })
      .mockRejectedValueOnce(new Error('Database unavailable'));

    await expect(service.anchorContract(contractId, ownerId)).rejects.toMatchObject({
      response: expect.objectContaining({ code: 'ANCHOR_CONFIRMATION_PERSIST_FAILED' }),
    });
    expect(anchorBatch).toHaveBeenCalledTimes(1);
    expect(anchorBatchUpdate).toHaveBeenCalledTimes(2);
    expect(anchorBatchUpdate).not.toHaveBeenCalledWith(
      expect.objectContaining({ data: expect.objectContaining({ status: AnchorStatus.FAILED }) }),
    );
  });
});
