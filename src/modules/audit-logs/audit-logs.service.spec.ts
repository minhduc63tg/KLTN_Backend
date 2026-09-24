import { NotFoundException } from '@nestjs/common';
import { jest } from '@jest/globals';
import { PrismaService } from '../../database/prisma.service.js';
import { AuditLogsService } from './audit-logs.service.js';

describe('AuditLogsService', () => {
  const contractFindFirst = jest.fn();
  const auditLogFindMany = jest.fn();
  const auditLogCount = jest.fn();
  const transaction = jest.fn(async (operations: Array<Promise<unknown>>) =>
    Promise.all(operations),
  );
  const prisma = {
    contract: { findFirst: contractFindFirst },
    auditLog: {
      findMany: auditLogFindMany,
      count: auditLogCount,
    },
    $transaction: transaction,
  } as unknown as PrismaService;
  const service = new AuditLogsService(prisma);
  const ownerId = '7a6d4551-94a7-4434-9c92-c169726399a7';
  const contractId = 'c5ba98bd-0ab4-4658-af11-83dad186251b';

  beforeEach(() => jest.clearAllMocks());

  it('rejects timeline access when the contract is not owned by the caller', async () => {
    contractFindFirst.mockResolvedValue(null);

    await expect(
      service.listContractTimeline(contractId, ownerId, { page: 1, limit: 20 }),
    ).rejects.toBeInstanceOf(NotFoundException);
    expect(auditLogFindMany).not.toHaveBeenCalled();
  });

  it('returns related contract events with actor details and pagination', async () => {
    contractFindFirst.mockResolvedValue({
      id: contractId,
      versions: [{ id: '9a988707-c34e-4558-b593-d86ca25abc18' }],
      appendices: [],
      signers: [{ id: '4ad9ad1f-f663-49a6-b4f8-b3b73cbe3b38' }],
    });
    const createdAt = new Date('2026-09-24T03:00:00.000Z');
    auditLogFindMany.mockResolvedValue([
      {
        id: '67e7892c-8ddb-4b63-b99d-bb7f3bf9c4ba',
        entityType: 'CONTRACT',
        entityId: contractId,
        action: 'CONTRACT_CREATED',
        actorId: ownerId,
        actorType: 'USER',
        metadata: { contractId },
        createdAt,
        actor: {
          id: ownerId,
          fullName: 'Owner',
          email: 'owner@example.com',
        },
      },
    ]);
    auditLogCount.mockResolvedValue(21);

    const result = await service.listContractTimeline(contractId, ownerId, {
      page: 2,
      limit: 20,
    });

    expect(contractFindFirst).toHaveBeenCalledWith(
      expect.objectContaining({ where: { id: contractId, createdBy: ownerId } }),
    );
    expect(auditLogFindMany).toHaveBeenCalledWith(
      expect.objectContaining({
        skip: 20,
        take: 20,
        orderBy: [{ createdAt: 'desc' }, { id: 'desc' }],
      }),
    );
    expect(result.data[0]).toEqual(
      expect.objectContaining({
        action: 'CONTRACT_CREATED',
        actor: expect.objectContaining({ fullName: 'Owner' }),
      }),
    );
    expect(result.totalPages).toBe(2);
  });
});
