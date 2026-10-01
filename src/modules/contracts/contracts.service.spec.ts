import { BadRequestException, ConflictException } from '@nestjs/common';
import { jest } from '@jest/globals';
import { PrismaService } from '../../database/prisma.service.js';
import { ContractStatus } from '../../generated/prisma/enums.js';
import { PartnersService } from '../partners/partners.service.js';
import { HashingService } from '../hashing/hashing.service.js';
import { CloudinaryService } from '../users/cloudinary.service.js';
import { ContractsService } from './contracts.service.js';

describe('ContractsService', () => {
  const contractCreate = jest.fn();
  const contractCount = jest.fn();
  const contractFindFirst = jest.fn();
  const contractFindMany = jest.fn();
  const contractFindUniqueOrThrow = jest.fn();
  const contractUpdateMany = jest.fn();
  const contractDeleteMany = jest.fn();
  const versionAggregate = jest.fn();
  const versionCreate = jest.fn();
  const auditLogCreate = jest.fn();
  const transaction = jest.fn(async (operation: unknown) => {
    if (Array.isArray(operation)) return Promise.all(operation);
    return (operation as (client: unknown) => Promise<unknown>)({
      contract: {
        create: contractCreate,
        deleteMany: contractDeleteMany,
        findUniqueOrThrow: contractFindUniqueOrThrow,
        updateMany: contractUpdateMany,
      },
      contractVersion: {
        aggregate: versionAggregate,
        create: versionCreate,
      },
      auditLog: { create: auditLogCreate },
    });
  });
  const prisma = {
    contract: {
      count: contractCount,
      create: contractCreate,
      findFirst: contractFindFirst,
      findMany: contractFindMany,
    },
    $transaction: transaction,
  } as unknown as PrismaService;
  const assertOwned = jest.fn();
  const partnersService = { assertOwned } as unknown as PartnersService;
  const hashingService = new HashingService();
  const uploadContractVersion = jest.fn();
  const deleteDocument = jest.fn();
  const cloudinaryService = {
    uploadContractVersion,
    deleteDocument,
  } as unknown as CloudinaryService;
  const service = new ContractsService(prisma, partnersService, hashingService, cloudinaryService);
  const ownerId = '7a6d4551-94a7-4434-9c92-c169726399a7';
  const contractId = 'c5ba98bd-0ab4-4658-af11-83dad186251b';
  const draftContract = {
    id: contractId,
    code: 'CTR-001',
    title: 'Contract',
    status: ContractStatus.DRAFT,
    partnerId: null,
    createdBy: ownerId,
    signingVersionId: null,
    effectiveDate: null,
    expiryDate: null,
    extractedData: null,
    createdAt: new Date(),
    updatedAt: new Date(),
    partner: null,
    _count: { versions: 0, appendices: 0 },
  };

  beforeEach(() => {
    jest.clearAllMocks();
    contractUpdateMany.mockResolvedValue({ count: 1 });
    contractDeleteMany.mockResolvedValue({ count: 1 });
  });

  it('rejects an expiry date before the effective date', async () => {
    await expect(
      service.create(ownerId, {
        code: 'CTR-001',
        title: 'Contract',
        effectiveDate: '2026-09-10',
        expiryDate: '2026-09-09',
      }),
    ).rejects.toBeInstanceOf(BadRequestException);
    expect(contractCreate).not.toHaveBeenCalled();
  });

  it('validates that a selected partner belongs to the creator', async () => {
    assertOwned.mockResolvedValue(undefined);
    contractCreate.mockResolvedValue(draftContract);

    await service.create(ownerId, {
      code: 'ctr-001',
      title: ' Contract ',
      partnerId: '304e89ca-0d25-42fd-b8b0-4ee12c5fd343',
    });

    expect(assertOwned).toHaveBeenCalledWith('304e89ca-0d25-42fd-b8b0-4ee12c5fd343', ownerId);
    expect(auditLogCreate).toHaveBeenCalledWith({
      data: expect.objectContaining({
        entityType: 'CONTRACT',
        entityId: contractId,
        action: 'CONTRACT_CREATED',
        actorId: ownerId,
      }),
    });
  });

  it('does not load extraction JSON for the contract list', async () => {
    const { extractedData: _extractedData, ...listRecord } = draftContract;
    contractFindMany.mockResolvedValue([listRecord]);
    contractCount.mockResolvedValue(1);

    const result = await service.list(ownerId, { page: 1, limit: 20 });

    expect(contractFindMany).toHaveBeenCalledWith(
      expect.objectContaining({
        select: expect.not.objectContaining({ extractedData: expect.anything() }),
      }),
    );
    expect(result.data[0]?.extractedData).toBeNull();
    expect(result.total).toBe(1);
  });

  it('allocates the next version number inside a serializable transaction', async () => {
    contractFindFirst.mockResolvedValue(draftContract);
    versionAggregate.mockResolvedValue({ _max: { versionNumber: 2 } });
    const version = {
      id: '4ad9ad1f-f663-49a6-b4f8-b3b73cbe3b38',
      contractId,
      versionNumber: 3,
      fileUrl: 'https://files.example.test/contract.pdf',
      fileHash: `0x${'a'.repeat(64)}`,
      filePublicId: 'KLTN/contracts/version-3.pdf',
      extractedData: null,
      changeNote: null,
      createdBy: ownerId,
      createdAt: new Date(),
    };
    versionCreate.mockResolvedValue(version);
    const file = {
      buffer: Buffer.from('%PDF-1.7 contract document'),
    } as Express.Multer.File;
    uploadContractVersion.mockResolvedValue({
      secure_url: version.fileUrl,
      public_id: version.filePublicId,
    });

    const result = await service.createVersion(contractId, ownerId, file, {});

    expect(result.versionNumber).toBe(3);
    expect(versionCreate).toHaveBeenCalledWith(
      expect.objectContaining({
        data: expect.objectContaining({
          versionNumber: 3,
          filePublicId: version.filePublicId,
        }),
      }),
    );
    expect(versionCreate.mock.calls[0][0].data.fileHash).toBe(
      hashingService.hashBuffer(file.buffer),
    );
    expect(auditLogCreate).toHaveBeenCalledWith({
      data: expect.objectContaining({
        entityType: 'CONTRACT_VERSION',
        entityId: version.id,
        action: 'CONTRACT_VERSION_CREATED',
      }),
    });
  });

  it('rejects an update when signing starts after the draft precheck', async () => {
    contractFindFirst.mockResolvedValue(draftContract);
    contractUpdateMany.mockResolvedValueOnce({ count: 0 });

    await expect(
      service.update(contractId, ownerId, { title: 'Changed contract' }),
    ).rejects.toMatchObject({
      response: expect.objectContaining({ code: 'CONTRACT_NOT_EDITABLE' }),
    });
    expect(contractFindUniqueOrThrow).not.toHaveBeenCalled();
  });

  it('rejects a delete when signing starts after the draft precheck', async () => {
    contractFindFirst.mockResolvedValue(draftContract);
    contractDeleteMany.mockResolvedValueOnce({ count: 0 });

    await expect(service.remove(contractId, ownerId)).rejects.toMatchObject({
      response: expect.objectContaining({ code: 'CONTRACT_NOT_EDITABLE' }),
    });
    expect(auditLogCreate).not.toHaveBeenCalled();
  });

  it('prevents adding versions to a non-draft contract', async () => {
    contractFindFirst.mockResolvedValue({ ...draftContract, status: ContractStatus.SIGNED });

    await expect(
      service.createVersion(
        contractId,
        ownerId,
        { buffer: Buffer.from('%PDF-1.7 contract document') } as Express.Multer.File,
        {},
      ),
    ).rejects.toBeInstanceOf(ConflictException);
    expect(transaction).not.toHaveBeenCalled();
  });

  it('allows a signed contract to receive a new appendix draft', async () => {
    contractFindFirst.mockResolvedValue({
      ...draftContract,
      status: ContractStatus.SIGNED,
    });

    await expect(
      service.assertOwnedAppendicesEditable(contractId, ownerId),
    ).resolves.toBeUndefined();
  });

  it('blocks appendix changes while the base contract signing is in progress', async () => {
    contractFindFirst.mockResolvedValue({
      ...draftContract,
      status: ContractStatus.PENDING_SIGNATURE,
    });

    await expect(service.assertOwnedAppendicesEditable(contractId, ownerId)).rejects.toMatchObject({
      response: expect.objectContaining({
        code: 'CONTRACT_APPENDICES_NOT_EDITABLE',
      }),
    });
  });
});
