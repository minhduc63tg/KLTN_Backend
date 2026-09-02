import { ConflictException } from '@nestjs/common';
import { jest } from '@jest/globals';
import { PrismaService } from '../../database/prisma.service.js';
import { AppendixStatus } from '../../generated/prisma/enums.js';
import { ContractsService } from '../contracts/contracts.service.js';
import { AppendicesService } from './appendices.service.js';

describe('AppendicesService', () => {
  const appendixCreate = jest.fn();
  const appendixFindFirst = jest.fn();
  const prisma = {
    appendix: {
      create: appendixCreate,
      findFirst: appendixFindFirst,
    },
  } as unknown as PrismaService;
  const assertOwnedDraft = jest.fn();
  const contractsService = { assertOwnedDraft } as unknown as ContractsService;
  const service = new AppendicesService(prisma, contractsService);
  const contractId = 'c5ba98bd-0ab4-4658-af11-83dad186251b';
  const ownerId = '7a6d4551-94a7-4434-9c92-c169726399a7';

  beforeEach(() => jest.clearAllMocks());

  it('stores file metadata directly on the appendix', async () => {
    const appendix = {
      id: '8ecf2507-eb07-42bf-912e-a77124fc31b8',
      contractId,
      code: 'APP-001',
      title: 'Payment appendix',
      status: AppendixStatus.DRAFT,
      fileUrl: 'https://files.example.test/appendix.pdf',
      fileHash: `0x${'b'.repeat(64)}`,
      effectiveDate: null,
      createdBy: ownerId,
      createdAt: new Date(),
      updatedAt: new Date(),
    };
    assertOwnedDraft.mockResolvedValue(undefined);
    appendixCreate.mockResolvedValue(appendix);

    await service.create(contractId, ownerId, {
      code: 'app-001',
      title: appendix.title,
      fileUrl: appendix.fileUrl,
      fileHash: appendix.fileHash,
    });

    expect(assertOwnedDraft).toHaveBeenCalledWith(contractId, ownerId);
    expect(appendixCreate).toHaveBeenCalledWith(
      expect.objectContaining({
        data: expect.objectContaining({
          code: 'APP-001',
          fileUrl: appendix.fileUrl,
          fileHash: appendix.fileHash,
        }),
      }),
    );
  });

  it('prevents editing a non-draft appendix', async () => {
    appendixFindFirst.mockResolvedValue({
      id: '8ecf2507-eb07-42bf-912e-a77124fc31b8',
      contractId,
      code: 'APP-001',
      title: 'Payment appendix',
      status: AppendixStatus.SIGNED,
      fileUrl: 'https://files.example.test/appendix.pdf',
      fileHash: `0x${'b'.repeat(64)}`,
      effectiveDate: null,
      createdBy: ownerId,
      createdAt: new Date(),
      updatedAt: new Date(),
    });

    await expect(
      service.update('8ecf2507-eb07-42bf-912e-a77124fc31b8', ownerId, {
        title: 'Changed title',
      }),
    ).rejects.toBeInstanceOf(ConflictException);
    expect(assertOwnedDraft).not.toHaveBeenCalled();
  });
});
