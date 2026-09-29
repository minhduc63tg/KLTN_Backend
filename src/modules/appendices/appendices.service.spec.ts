import { ConflictException } from '@nestjs/common';
import { jest } from '@jest/globals';
import { PrismaService } from '../../database/prisma.service.js';
import { AppendixStatus } from '../../generated/prisma/enums.js';
import { ContractsService } from '../contracts/contracts.service.js';
import { HashingService } from '../hashing/hashing.service.js';
import { CloudinaryService } from '../users/cloudinary.service.js';
import { AppendicesService } from './appendices.service.js';

describe('AppendicesService', () => {
  const appendixCreate = jest.fn();
  const appendixFindFirst = jest.fn();
  const appendixUpdate = jest.fn();
  const appendixUpdateMany = jest.fn();
  const appendixDelete = jest.fn();
  const contractUpdateMany = jest.fn();
  const auditLogCreate = jest.fn();
  const transaction = jest.fn(async (callback: (client: unknown) => Promise<unknown>) =>
    callback({
      appendix: {
        create: appendixCreate,
        update: appendixUpdate,
        updateMany: appendixUpdateMany,
        delete: appendixDelete,
      },
      contract: { updateMany: contractUpdateMany },
      auditLog: { create: auditLogCreate },
    }),
  );
  const prisma = {
    appendix: {
      create: appendixCreate,
      findFirst: appendixFindFirst,
      update: appendixUpdate,
      delete: appendixDelete,
    },
    $transaction: transaction,
  } as unknown as PrismaService;
  const assertOwnedAppendicesEditable = jest.fn();
  const contractsService = {
    assertOwnedAppendicesEditable,
  } as unknown as ContractsService;
  const hashingService = new HashingService();
  const uploadAppendix = jest.fn();
  const deleteDocument = jest.fn();
  const cloudinaryService = {
    uploadAppendix,
    deleteDocument,
  } as unknown as CloudinaryService;
  const service = new AppendicesService(
    prisma,
    contractsService,
    hashingService,
    cloudinaryService,
  );
  const contractId = 'c5ba98bd-0ab4-4658-af11-83dad186251b';
  const ownerId = '7a6d4551-94a7-4434-9c92-c169726399a7';
  const appendixId = '8ecf2507-eb07-42bf-912e-a77124fc31b8';
  const file = {
    buffer: Buffer.from('%PDF-1.7 appendix document'),
    originalname: 'appendix.pdf',
    mimetype: 'application/pdf',
    size: 28,
  } as Express.Multer.File;
  const appendix = {
    id: appendixId,
    contractId,
    code: 'APP-001',
    title: 'Payment appendix',
    status: AppendixStatus.DRAFT,
    fileUrl: 'https://files.example.test/appendix.pdf',
    fileHash: hashingService.hashBuffer(file.buffer),
    filePublicId: 'KLTN/appendices/appendix.pdf',
    effectiveDate: null,
    createdBy: ownerId,
    createdAt: new Date(),
    updatedAt: new Date(),
  };

  beforeEach(() => {
    jest.clearAllMocks();
    contractUpdateMany.mockResolvedValue({ count: 1 });
    appendixUpdateMany.mockResolvedValue({ count: 1 });
  });

  it('uploads and hashes appendix bytes on the server', async () => {
    assertOwnedAppendicesEditable.mockResolvedValue(undefined);
    uploadAppendix.mockResolvedValue({
      secure_url: appendix.fileUrl,
      public_id: appendix.filePublicId,
    });
    appendixCreate.mockResolvedValue(appendix);

    await service.create(contractId, ownerId, file, {
      code: 'app-001',
      title: appendix.title,
    });

    expect(uploadAppendix).toHaveBeenCalledWith(file);
    expect(appendixCreate).toHaveBeenCalledWith(
      expect.objectContaining({
        data: expect.objectContaining({
          code: 'APP-001',
          fileUrl: appendix.fileUrl,
          fileHash: hashingService.hashBuffer(file.buffer),
          filePublicId: appendix.filePublicId,
        }),
      }),
    );
    expect(auditLogCreate).toHaveBeenCalledWith({
      data: expect.objectContaining({
        entityType: 'APPENDIX',
        entityId: appendixId,
        action: 'APPENDIX_CREATED',
        actorId: ownerId,
      }),
    });
  });

  it('replaces a draft appendix file and removes the previous raw resource', async () => {
    appendixFindFirst.mockResolvedValue(appendix);
    assertOwnedAppendicesEditable.mockResolvedValue(undefined);
    uploadAppendix.mockResolvedValue({
      secure_url: 'https://files.example.test/replacement.pdf',
      public_id: 'KLTN/appendices/replacement.pdf',
    });
    appendixUpdate.mockResolvedValue({
      ...appendix,
      fileUrl: 'https://files.example.test/replacement.pdf',
      filePublicId: 'KLTN/appendices/replacement.pdf',
    });

    await service.update(appendixId, ownerId, {}, file);

    expect(appendixUpdate).toHaveBeenCalledWith(
      expect.objectContaining({
        data: expect.objectContaining({
          fileHash: hashingService.hashBuffer(file.buffer),
          filePublicId: 'KLTN/appendices/replacement.pdf',
        }),
      }),
    );
    expect(deleteDocument).toHaveBeenCalledWith(appendix.filePublicId);
  });

  it('prevents editing a non-draft appendix before uploading a replacement', async () => {
    appendixFindFirst.mockResolvedValue({ ...appendix, status: AppendixStatus.SIGNED });

    await expect(
      service.update(appendixId, ownerId, { title: 'Changed title' }),
    ).rejects.toBeInstanceOf(ConflictException);
    expect(assertOwnedAppendicesEditable).not.toHaveBeenCalled();
    expect(uploadAppendix).not.toHaveBeenCalled();
  });

  it('rejects a replacement and removes only the new upload when signing wins the race', async () => {
    appendixFindFirst.mockResolvedValue(appendix);
    assertOwnedAppendicesEditable.mockResolvedValue(undefined);
    uploadAppendix.mockResolvedValue({
      secure_url: 'https://files.example.test/replacement.pdf',
      public_id: 'KLTN/appendices/replacement.pdf',
    });
    appendixUpdateMany.mockResolvedValueOnce({ count: 0 });

    await expect(service.update(appendixId, ownerId, {}, file)).rejects.toMatchObject({
      response: expect.objectContaining({ code: 'APPENDIX_NOT_EDITABLE' }),
    });

    expect(appendixUpdate).not.toHaveBeenCalled();
    expect(deleteDocument).toHaveBeenCalledWith('KLTN/appendices/replacement.pdf');
    expect(deleteDocument).not.toHaveBeenCalledWith(appendix.filePublicId);
  });

  it('rejects deletion when signing wins after the draft precheck', async () => {
    appendixFindFirst.mockResolvedValue(appendix);
    assertOwnedAppendicesEditable.mockResolvedValue(undefined);
    appendixUpdateMany.mockResolvedValueOnce({ count: 0 });

    await expect(service.remove(appendixId, ownerId)).rejects.toMatchObject({
      response: expect.objectContaining({ code: 'APPENDIX_NOT_EDITABLE' }),
    });

    expect(appendixDelete).not.toHaveBeenCalled();
    expect(deleteDocument).not.toHaveBeenCalled();
  });
});
