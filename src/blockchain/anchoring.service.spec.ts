import { ConflictException, NotFoundException, ServiceUnavailableException } from '@nestjs/common';
import { jest } from '@jest/globals';
import { PrismaService } from '../database/prisma.service.js';
import {
  AnchorStatus,
  AnchoringStrategy,
  AppendixStatus,
  ContractStatus,
} from '../generated/prisma/enums.js';
import { AnchoringService } from './anchoring.service.js';
import { BlockchainService } from './blockchain.service.js';
import { MerkleService } from './merkle.service.js';
import { AnchorSubmissionService } from './anchor-submission.service.js';

describe('AnchoringService', () => {
  const contractId = '8f631b66-c782-45c4-9740-b3efbf24a663';
  const ownerId = 'e4841dc0-f576-4108-b4ff-01e708aba399';
  const signingVersionId = '8d7c18fc-d60e-4488-bccb-eb5399e3fe1b';
  const appendixId = '5c2cab31-e071-42cb-aefe-fe833253d833';
  const finalArtifactId = '734b688a-b826-4cec-b347-b17494c2d4ac';
  const batchId = '701f95e8-ec23-4e43-88ef-b0c0183ba651';
  const fileHash = `0x${'a'.repeat(64)}`;
  const finalFileHash = `0x${'c'.repeat(64)}`;
  const txHash = `0x${'b'.repeat(64)}`;
  const now = new Date('2026-09-12T00:00:00.000Z');

  const contractFindFirst = jest.fn();
  const appendixFindFirst = jest.fn();
  const anchorItemFindFirst = jest.fn();
  const anchorBatchCreate = jest.fn();
  const anchorBatchUpdate = jest.fn();
  const transaction = jest.fn();
  const broadcastAnchorBatch = jest.fn();
  const getDeploymentMetadata = jest.fn();
  const isCurrentDeployment = jest.fn();
  const getAnchoredBatch = jest.fn();
  const isTransactionMissing = jest.fn();
  const anchorBatchUpdateMany = jest.fn();
  const deployment = {
    chainId: 80002n,
    networkKey: 'polygon-amoy',
    contractAddress: '0x0000000000000000000000000000000000000010',
    deploymentId: 'contract-registry-v1',
    executorAddress: '0x0000000000000000000000000000000000000001',
    requiredConfirmations: 3,
  };

  const merkleResult = new MerkleService().buildMerkleRoot([fileHash, finalFileHash]);
  const pendingBatch = {
    id: batchId,
    merkleRoot: merkleResult.merkleRoot,
    txHash: null,
    strategy: AnchoringStrategy.INDIVIDUAL,
    status: AnchorStatus.PENDING,
    itemCount: 2,
    gasUsed: null,
    blockNumber: null,
    networkKey: null,
    chainId: null,
    contractAddress: null,
    deploymentId: null,
    executorAddress: null,
    walletNonce: null,
    onChainBatchId: null,
    requiredConfirmations: 1,
    observedConfirmations: 0,
    blockHash: null,
    failureCode: null,
    errorMessage: null,
    reconciliationAttempts: 0,
    createdAt: now,
    broadcastAt: null,
    submittedAt: null,
    lastCheckedAt: null,
    nextCheckAt: null,
    confirmedAt: null,
  };

  const prisma = {
    anchorBatch: { update: anchorBatchUpdate, updateMany: anchorBatchUpdateMany },
    anchorItem: { findFirst: anchorItemFindFirst },
    $transaction: transaction,
  } as unknown as PrismaService;
  const blockchainService = {
    broadcastAnchorBatch,
    getDeploymentMetadata,
    getConfiguredIdentity: () => ({ chainId: null, contractAddress: null }),
    isCurrentDeployment,
    getAnchoredBatch,
    isTransactionMissing,
  } as unknown as BlockchainService;
  const service = new AnchoringService(prisma, new MerkleService(), blockchainService, {
    submit: broadcastAnchorBatch,
  } as unknown as AnchorSubmissionService);

  beforeEach(() => {
    jest.clearAllMocks();
    getDeploymentMetadata.mockResolvedValue(deployment);
    isCurrentDeployment.mockReturnValue(true);
    getAnchoredBatch.mockResolvedValue(null);
    isTransactionMissing.mockResolvedValue(true);
    anchorBatchUpdateMany.mockResolvedValue({ count: 1 });
    contractFindFirst.mockResolvedValue({
      id: contractId,
      status: ContractStatus.SIGNED,
      signingVersionId,
      signingVersion: { id: signingVersionId, contractId, fileHash },
      finalArtifact: {
        id: finalArtifactId,
        fileHash: finalFileHash,
        sourceFileHash: fileHash,
      },
    });
    anchorItemFindFirst.mockResolvedValue(null);
    anchorBatchCreate.mockResolvedValue(pendingBatch);
    transaction.mockImplementation(async (callback: (client: unknown) => Promise<unknown>) =>
      callback({
        contract: { findFirst: contractFindFirst },
        appendix: { findFirst: appendixFindFirst },
        anchorItem: { findFirst: anchorItemFindFirst },
        anchorBatch: { create: anchorBatchCreate },
      }),
    );
    broadcastAnchorBatch.mockResolvedValue({
      ...pendingBatch,
      status: AnchorStatus.SUBMITTED,
      submittedAt: now,
      nextCheckAt: now,
      txHash,
      walletNonce: 9n,
      chainId: 80002n,
      networkKey: 'polygon-amoy',
      contractAddress: '0x0000000000000000000000000000000000000010',
      deploymentId: 'contract-registry-v1',
      executorAddress: '0x0000000000000000000000000000000000000001',
      requiredConfirmations: 3,
      broadcastAt: now,
    });
    anchorBatchUpdate.mockImplementation(async ({ data }: { data: Record<string, unknown> }) => ({
      ...pendingBatch,
      ...data,
    }));
  });

  function ownedConfirmedBatch() {
    return {
      batch: {
        ...pendingBatch,
        ...deployment,
        chainId: 31337n,
        txHash,
        status: AnchorStatus.CONFIRMED,
        items: [
          { contractVersionId: signingVersionId, appendixId: null, finalArtifactId: null },
          { contractVersionId: null, appendixId: null, finalArtifactId },
        ],
      },
    };
  }

  it('scopes duplicate protection to the current network and saves identity before broadcasting', async () => {
    await service.anchorContract(contractId, ownerId);
    expect(anchorItemFindFirst).toHaveBeenCalledWith(
      expect.objectContaining({
        where: expect.objectContaining({
          batch: {
            status: { in: [AnchorStatus.PENDING, AnchorStatus.SUBMITTED, AnchorStatus.CONFIRMED] },
            OR: [
              { chainId: null },
              {
                chainId: 80002n,
                contractAddress: { equals: deployment.contractAddress, mode: 'insensitive' },
              },
            ],
          },
        }),
      }),
    );
    expect(anchorBatchCreate).toHaveBeenCalledWith(
      expect.objectContaining({ data: expect.objectContaining(deployment) }),
    );
  });

  it('scopes local duplicate protection to the current run, not legacy reservations from old nodes', async () => {
    const local = { ...deployment, chainId: 31337n, chainInstanceId: `0x${'f'.repeat(64)}` };
    getDeploymentMetadata.mockResolvedValueOnce(local);
    await service.anchorContract(contractId, ownerId);
    expect(anchorItemFindFirst).toHaveBeenCalledWith(
      expect.objectContaining({
        where: expect.objectContaining({
          batch: {
            status: { in: [AnchorStatus.PENDING, AnchorStatus.SUBMITTED, AnchorStatus.CONFIRMED] },
            chainId: 31337n,
            chainInstanceId: local.chainInstanceId,
            contractAddress: { equals: local.contractAddress, mode: 'insensitive' },
          },
        }),
      }),
    );
    expect(anchorBatchCreate).toHaveBeenCalledWith(
      expect.objectContaining({
        data: expect.objectContaining({ chainInstanceId: local.chainInstanceId }),
      }),
    );
  });

  it('releases lost evidence only after checking both receipt and transaction, preserving history', async () => {
    anchorItemFindFirst.mockResolvedValue(ownedConfirmedBatch());
    await service.releaseMissingAnchor(batchId, ownerId);
    expect(isTransactionMissing).toHaveBeenCalledWith(txHash);
    const update = anchorBatchUpdateMany.mock.calls[0][0] as { data: Record<string, unknown> };
    expect(update.data).toMatchObject({
      status: AnchorStatus.FAILED,
      failureCode: 'ANCHOR_EVIDENCE_MISSING',
    });
    expect(update.data).not.toHaveProperty('txHash');
    expect(update.data).not.toHaveProperty('confirmedAt');
    expect(broadcastAnchorBatch).not.toHaveBeenCalled();
  });

  it('preserves explicit local recovery after the monitor demotes a missing confirmation', async () => {
    const item = ownedConfirmedBatch();
    anchorItemFindFirst.mockResolvedValue({
      batch: { ...item.batch, status: AnchorStatus.SUBMITTED, reorgCount: 1, missingChecks: 3 },
    });
    await service.releaseMissingAnchor(batchId, ownerId);
    expect(anchorBatchUpdateMany).toHaveBeenCalledWith(
      expect.objectContaining({
        where: expect.objectContaining({ status: AnchorStatus.SUBMITTED }),
        data: expect.objectContaining({ status: AnchorStatus.FAILED, processingToken: null }),
      }),
    );
  });

  it('never unlocks public-chain evidence based only on one RPC reporting missing', async () => {
    const item = ownedConfirmedBatch();
    anchorItemFindFirst.mockResolvedValue({ batch: { ...item.batch, chainId: 80002n } });
    await expect(service.releaseMissingAnchor(batchId, ownerId)).rejects.toMatchObject({
      response: expect.objectContaining({ code: 'ANCHOR_RECOVERY_NOT_ALLOWED' }),
    });
    expect(anchorBatchUpdateMany).not.toHaveBeenCalled();
  });

  it('does not release evidence still present on-chain or in the transaction pool', async () => {
    anchorItemFindFirst.mockResolvedValue(ownedConfirmedBatch());
    isTransactionMissing.mockResolvedValue(false);
    await expect(service.releaseMissingAnchor(batchId, ownerId)).rejects.toMatchObject({
      response: expect.objectContaining({ code: 'ANCHOR_EVIDENCE_STILL_PRESENT' }),
    });
    expect(anchorBatchUpdateMany).not.toHaveBeenCalled();
  });

  it('does not change anchor state on an RPC outage during recovery', async () => {
    anchorItemFindFirst.mockResolvedValue(ownedConfirmedBatch());
    getAnchoredBatch.mockRejectedValue(new Error('RPC unavailable'));
    await expect(service.releaseMissingAnchor(batchId, ownerId)).rejects.toBeInstanceOf(
      ServiceUnavailableException,
    );
    expect(anchorBatchUpdateMany).not.toHaveBeenCalled();
  });

  it('never releases historical evidence through an RPC on a different deployment', async () => {
    anchorItemFindFirst.mockResolvedValue(ownedConfirmedBatch());
    isCurrentDeployment.mockReturnValue(false);
    await expect(service.releaseMissingAnchor(batchId, ownerId)).rejects.toMatchObject({
      response: expect.objectContaining({ code: 'ANCHOR_RECOVERY_NOT_ALLOWED' }),
    });
    expect(getAnchoredBatch).not.toHaveBeenCalled();
    expect(anchorBatchUpdateMany).not.toHaveBeenCalled();
  });

  it('does not reveal another owner anchor or release it', async () => {
    await expect(service.releaseMissingAnchor(batchId, ownerId)).rejects.toBeInstanceOf(
      NotFoundException,
    );
    expect(anchorBatchUpdateMany).not.toHaveBeenCalled();
  });

  it('anchors the frozen source and canonical final artifact in one batch', async () => {
    const result = await service.anchorContract(contractId, ownerId);

    expect(contractFindFirst).toHaveBeenCalledWith({
      where: { id: contractId, createdBy: ownerId },
      select: expect.objectContaining({ signingVersionId: true }),
    });
    expect(anchorBatchCreate).toHaveBeenCalledWith({
      data: {
        ...deployment,
        strategy: AnchoringStrategy.INDIVIDUAL,
        status: AnchorStatus.PENDING,
        itemCount: 2,
        merkleRoot: merkleResult.merkleRoot,
        items: {
          create: [
            {
              contractVersionId: signingVersionId,
              leafHash: merkleResult.items[0].leafHash,
              merkleProof: merkleResult.items[0].merkleProof,
              position: 0,
            },
            {
              finalArtifactId,
              leafHash: merkleResult.items[1].leafHash,
              merkleProof: merkleResult.items[1].merkleProof,
              position: 1,
            },
          ],
        },
      },
      select: expect.any(Object),
    });
    expect(broadcastAnchorBatch).toHaveBeenCalledWith(batchId, merkleResult.merkleRoot);
    expect(result).toEqual(
      expect.objectContaining({
        id: batchId,
        targetType: 'CONTRACT_VERSION',
        contractVersionId: signingVersionId,
        appendixId: null,
        finalArtifactId,
        merkleRoot: merkleResult.merkleRoot,
        status: AnchorStatus.SUBMITTED,
        txHash,
        chainId: '80002',
        walletNonce: '9',
        requiredConfirmations: 3,
        observedConfirmations: 0,
      }),
    );
  });

  it('restores the latest owned anchor operation for a contract version', async () => {
    anchorItemFindFirst.mockResolvedValueOnce({ batchId }).mockResolvedValueOnce({
      batch: {
        ...pendingBatch,
        items: [
          { contractVersionId: signingVersionId, appendixId: null, finalArtifactId: null },
          { contractVersionId: null, appendixId: null, finalArtifactId },
        ],
      },
    });

    const result = await service.getLatestForContractVersion(signingVersionId, ownerId);

    expect(anchorItemFindFirst).toHaveBeenNthCalledWith(
      1,
      expect.objectContaining({
        where: {
          contractVersionId: signingVersionId,
          contractVersion: { contract: { createdBy: ownerId } },
        },
        orderBy: { batch: { createdAt: 'desc' } },
      }),
    );
    expect(result).toMatchObject({
      id: batchId,
      contractVersionId: signingVersionId,
      finalArtifactId,
      status: AnchorStatus.PENDING,
    });
  });

  it('does not reveal whether a contract owned by another account exists', async () => {
    contractFindFirst.mockResolvedValue(null);

    await expect(service.anchorContract(contractId, ownerId)).rejects.toBeInstanceOf(
      NotFoundException,
    );
    expect(anchorBatchCreate).not.toHaveBeenCalled();
    expect(broadcastAnchorBatch).not.toHaveBeenCalled();
  });

  it('rejects a contract before every signer has signed', async () => {
    contractFindFirst.mockResolvedValue({
      id: contractId,
      status: ContractStatus.PARTIALLY_SIGNED,
      signingVersionId,
      signingVersion: { id: signingVersionId, contractId, fileHash },
      finalArtifact: {
        id: finalArtifactId,
        fileHash: finalFileHash,
        sourceFileHash: fileHash,
      },
    });

    await expect(service.anchorContract(contractId, ownerId)).rejects.toMatchObject({
      response: expect.objectContaining({
        code: 'CONTRACT_NOT_READY_FOR_ANCHOR',
      }),
    });
    expect(anchorBatchCreate).not.toHaveBeenCalled();
  });

  it('rejects a finalized contract without a frozen signing version', async () => {
    contractFindFirst.mockResolvedValue({
      id: contractId,
      status: ContractStatus.SIGNED,
      signingVersionId: null,
      signingVersion: null,
      finalArtifact: null,
    });

    await expect(service.anchorContract(contractId, ownerId)).rejects.toBeInstanceOf(
      ConflictException,
    );
    expect(anchorBatchCreate).not.toHaveBeenCalled();
  });

  it('prevents anchoring an already confirmed frozen version again', async () => {
    anchorItemFindFirst.mockResolvedValue({
      batch: { status: AnchorStatus.CONFIRMED },
    });

    await expect(service.anchorContract(contractId, ownerId)).rejects.toMatchObject({
      response: expect.objectContaining({
        code: 'CONTRACT_VERSION_ALREADY_ANCHORED',
      }),
    });
    expect(anchorBatchCreate).not.toHaveBeenCalled();
    expect(broadcastAnchorBatch).not.toHaveBeenCalled();
  });

  it('delegates durable submission and does not overwrite its state on error', async () => {
    broadcastAnchorBatch.mockRejectedValue(
      new ServiceUnavailableException('Preparation unavailable'),
    );
    await expect(service.anchorContract(contractId, ownerId)).rejects.toBeInstanceOf(
      ServiceUnavailableException,
    );
    expect(anchorBatchUpdate).not.toHaveBeenCalled();
  });

  it('anchors the appendix source and canonical final artifact in one batch', async () => {
    appendixFindFirst.mockResolvedValue({
      id: appendixId,
      status: AppendixStatus.SIGNED,
      fileHash,
      finalArtifact: {
        id: finalArtifactId,
        fileHash: finalFileHash,
        sourceFileHash: fileHash,
      },
    });

    const result = await service.anchorAppendix(appendixId, ownerId);

    expect(appendixFindFirst).toHaveBeenCalledWith({
      where: { id: appendixId, contract: { createdBy: ownerId } },
      select: expect.objectContaining({
        id: true,
        status: true,
        fileHash: true,
      }),
    });
    expect(anchorBatchCreate).toHaveBeenCalledWith({
      data: {
        strategy: AnchoringStrategy.INDIVIDUAL,
        ...deployment,
        status: AnchorStatus.PENDING,
        itemCount: 2,
        merkleRoot: merkleResult.merkleRoot,
        items: {
          create: [
            {
              appendixId,
              leafHash: merkleResult.items[0].leafHash,
              merkleProof: merkleResult.items[0].merkleProof,
              position: 0,
            },
            {
              finalArtifactId,
              leafHash: merkleResult.items[1].leafHash,
              merkleProof: merkleResult.items[1].merkleProof,
              position: 1,
            },
          ],
        },
      },
      select: expect.any(Object),
    });
    expect(broadcastAnchorBatch).toHaveBeenCalledWith(batchId, merkleResult.merkleRoot);
    expect(result).toEqual(
      expect.objectContaining({
        targetType: 'APPENDIX',
        contractVersionId: null,
        appendixId,
        finalArtifactId,
        status: AnchorStatus.SUBMITTED,
      }),
    );
  });

  it('rejects an appendix before every signer has signed', async () => {
    appendixFindFirst.mockResolvedValue({
      id: appendixId,
      status: AppendixStatus.PENDING_SIGNATURE,
      fileHash,
      finalArtifact: null,
    });

    await expect(service.anchorAppendix(appendixId, ownerId)).rejects.toMatchObject({
      response: expect.objectContaining({
        code: 'APPENDIX_NOT_READY_FOR_ANCHOR',
      }),
    });
    expect(anchorBatchCreate).not.toHaveBeenCalled();
  });

  it('does not expose an appendix belonging to another account', async () => {
    appendixFindFirst.mockResolvedValue(null);

    await expect(service.anchorAppendix(appendixId, ownerId)).rejects.toBeInstanceOf(
      NotFoundException,
    );
    expect(anchorBatchCreate).not.toHaveBeenCalled();
    expect(broadcastAnchorBatch).not.toHaveBeenCalled();
  });

  it('prevents anchoring an already confirmed appendix again', async () => {
    appendixFindFirst.mockResolvedValue({
      id: appendixId,
      status: AppendixStatus.SIGNED,
      fileHash,
      finalArtifact: {
        id: finalArtifactId,
        fileHash: finalFileHash,
        sourceFileHash: fileHash,
      },
    });
    anchorItemFindFirst.mockResolvedValue({
      batch: { status: AnchorStatus.CONFIRMED },
    });

    await expect(service.anchorAppendix(appendixId, ownerId)).rejects.toMatchObject({
      response: expect.objectContaining({ code: 'APPENDIX_ALREADY_ANCHORED' }),
    });
    expect(anchorBatchCreate).not.toHaveBeenCalled();
    expect(broadcastAnchorBatch).not.toHaveBeenCalled();
  });

  it('returns the current reconciliation status only through an owned anchor item', async () => {
    anchorItemFindFirst.mockResolvedValue({
      batch: {
        ...pendingBatch,
        status: AnchorStatus.SUBMITTED,
        txHash,
        networkKey: 'polygon-amoy',
        chainId: 80002n,
        contractAddress: '0x0000000000000000000000000000000000000010',
        deploymentId: 'contract-registry-v1',
        executorAddress: '0x0000000000000000000000000000000000000001',
        walletNonce: 9n,
        requiredConfirmations: 3,
        observedConfirmations: 1,
        broadcastAt: now,
        submittedAt: now,
        nextCheckAt: now,
        items: [
          {
            contractVersionId: signingVersionId,
            appendixId: null,
            finalArtifactId: null,
          },
          { contractVersionId: null, appendixId: null, finalArtifactId },
        ],
      },
    });

    const result = await service.getOwnedBatch(batchId, ownerId);

    expect(result).toEqual(
      expect.objectContaining({
        id: batchId,
        status: AnchorStatus.SUBMITTED,
        txHash,
        chainId: '80002',
        observedConfirmations: 1,
        finalArtifactId,
      }),
    );
  });
});
