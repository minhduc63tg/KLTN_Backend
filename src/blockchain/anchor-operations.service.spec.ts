import { ConfigService } from '@nestjs/config';
import { jest } from '@jest/globals';
import { AnchorOperationsService } from './anchor-operations.service.js';
import { AnchorBatchResponseDto } from './dto/anchor-batch-response.dto.js';
import { ListAnchorOperationsDto, AnchorOperationsView } from './dto/anchor-operations.dto.js';

describe('AnchorOperationsService', () => {
  const findMany = jest.fn();
  const count = jest.fn();
  const findUnique = jest.fn();
  const audit = jest.fn();
  const checkNow = jest.fn();
  const identity = {
    chainId: 31337n,
    chainInstanceId: `0x${'c'.repeat(64)}`,
    contractAddress: '0x0000000000000000000000000000000000000010',
  };
  const config = { get: () => undefined } as unknown as ConfigService;
  const service = new AnchorOperationsService(
    { anchorBatch: { findMany, count, findUnique }, auditLog: { create: audit } } as never,
    {
      getConfiguredIdentity: () => identity,
      refreshRuntimeIdentity: async () => undefined,
      isCurrentDeployment: () => true,
      isConfigured: () => true,
    } as never,
    { checkNow } as never,
    config,
  );
  beforeEach(() => {
    jest.clearAllMocks();
    findMany.mockResolvedValue([]);
    count.mockResolvedValue(0);
  });

  it('applies operational attention only when requested on the configured chain and run', async () => {
    const query = new ListAnchorOperationsDto();
    query.view = AnchorOperationsView.ATTENTION;
    await service.list(query);
    expect(findMany).toHaveBeenCalledWith(
      expect.objectContaining({
        where: {
          AND: expect.arrayContaining([
            {
              chainId: 31337n,
              chainInstanceId: identity.chainInstanceId,
              contractAddress: { equals: identity.contractAddress, mode: 'insensitive' },
            },
            expect.objectContaining({ OR: expect.arrayContaining([{ status: 'FAILED' }]) }),
          ]),
        },
      }),
    );
  });

  it('does not silently intersect a confirmed status filter with operational attention', async () => {
    const query = new ListAnchorOperationsDto();
    query.status = 'CONFIRMED';
    expect(query.view).toBe(AnchorOperationsView.ALL);
    await service.list(query);
    expect(findMany).toHaveBeenCalledWith(
      expect.objectContaining({
        where: {
          AND: [
            { status: 'CONFIRMED' },
            {
              chainId: 31337n,
              chainInstanceId: identity.chainInstanceId,
              contractAddress: { equals: identity.contractAddress, mode: 'insensitive' },
            },
          ],
        },
      }),
    );
  });

  it('never exposes durable signed payloads through the response mapper', () => {
    const record = {
      id: 'batch',
      merkleRoot: `0x${'a'.repeat(64)}`,
      txHash: null,
      strategy: 'INDIVIDUAL',
      status: 'SUBMITTED',
      createdAt: new Date(),
      signedTransaction: 'SECRET_SIGNED_PAYLOAD',
      transactionHistory: [],
      walletNonce: 1n,
    };
    const mapped = AnchorBatchResponseDto.fromRecord(record as never, {
      contractVersionId: 'version',
      appendixId: null,
      finalArtifactId: null,
    });
    expect(JSON.stringify(mapped)).not.toContain('SECRET_SIGNED_PAYLOAD');
    expect(mapped).not.toHaveProperty('signedTransaction');
  });

  it('requires an existing batch before recording operational actions', async () => {
    findUnique.mockResolvedValue(null);
    await expect(service.act('missing', 'actor')).rejects.toMatchObject({
      response: expect.objectContaining({ code: 'ANCHOR_BATCH_NOT_FOUND' }),
    });
    expect(checkNow).not.toHaveBeenCalled();
    expect(audit).not.toHaveBeenCalled();
  });

  it('records operator intent before checking the RPC', async () => {
    findUnique.mockResolvedValue({ id: 'batch' });
    audit.mockRejectedValue(new Error('Audit unavailable'));
    await expect(service.act('batch', 'actor', true)).rejects.toThrow('Audit unavailable');
    expect(checkNow).not.toHaveBeenCalled();
  });
});
