import { BadGatewayException, ConflictException, NotFoundException } from '@nestjs/common';
import { jest } from '@jest/globals';
import { ContractStatus } from '../../generated/prisma/enums.js';
import { HashingService } from '../hashing/hashing.service.js';
import { AiExtractionService } from './ai-extraction.service.js';
import {
  CONTRACT_EXTRACTION_DISCLAIMER,
  CONTRACT_EXTRACTION_SCHEMA_VERSION,
} from './dto/contract-extraction-response.dto.js';

describe('AiExtractionService', () => {
  const contractId = 'd28a0c2d-9c32-4f42-a9e9-f783dd1bfe95';
  const versionId = '8d7c18fc-d60e-4488-bccb-eb5399e3fe1b';
  const ownerId = '5ad6f617-afb7-407f-b2d2-bb83a20bf98d';
  const fileBuffer = Buffer.from('%PDF-1.7 contract');
  const hashingService = new HashingService();
  const fileHash = hashingService.hashBuffer(fileBuffer);
  const extractedData = {
    documentTitle: 'Hợp đồng dịch vụ',
    contractNumber: 'HD-001',
    contractType: 'Dịch vụ',
    summary: 'Cung cấp dịch vụ phần mềm.',
    parties: [
      {
        name: 'Công ty A',
        role: 'Bên A',
        taxCode: null,
        address: null,
        representative: null,
      },
    ],
    effectiveDate: '2026-09-15',
    expiryDate: null,
    signedDate: null,
    currency: 'VND',
    totalValue: '100000000',
    paymentTerms: ['Thanh toán trong 30 ngày.'],
    keyTerms: ['Thời hạn 12 tháng.'],
    obligations: [
      {
        party: 'Bên A',
        description: 'Thanh toán đúng hạn.',
        dueDate: null,
      },
    ],
    terminationTerms: [],
    governingLaw: 'Pháp luật Việt Nam',
    warnings: [],
    sourceReferences: [
      {
        field: 'contractNumber',
        page: 1,
        excerpt: 'Số: HD-001',
        confidence: 'HIGH',
      },
    ],
  };

  const contractVersionFindFirst = jest.fn();
  const contractVersionUpdateMany = jest.fn();
  const auditLogCreate = jest.fn();
  const downloadDocument = jest.fn();
  const extractDocument = jest.fn();
  const prisma = {
    contractVersion: {
      findFirst: contractVersionFindFirst,
      updateMany: contractVersionUpdateMany,
    },
    auditLog: { create: auditLogCreate },
    $transaction: jest.fn(async (callback: (transaction: unknown) => Promise<unknown>) =>
      callback(prisma),
    ),
  };
  const cloudinary = { downloadDocument };
  const gemini = { extractDocument };
  const service = new AiExtractionService(
    prisma as never,
    cloudinary as never,
    hashingService,
    gemini as never,
  );

  it('does not call AI for an archived draft', async () => {
    contractVersionFindFirst.mockResolvedValueOnce({
      id: versionId,
      contractId,
      contract: { status: ContractStatus.DRAFT, archivedAt: new Date() },
    });
    await expect(
      service.extractContractVersion(contractId, versionId, ownerId),
    ).rejects.toMatchObject({ response: { code: 'DOCUMENT_ARCHIVED' } });
    expect(extractDocument).not.toHaveBeenCalled();
  });

  beforeEach(() => {
    jest.clearAllMocks();
    contractVersionFindFirst.mockResolvedValue({
      id: versionId,
      contractId,
      fileHash,
      filePublicId: 'KLTN/contracts/source',
      extractedData: null,
      extractionRevision: 0,
      contract: {
        id: contractId,
        status: ContractStatus.DRAFT,
      },
    });
    downloadDocument.mockResolvedValue(fileBuffer);
    extractDocument.mockResolvedValue({
      output: extractedData,
      model: 'gemini-2.5-flash-001',
    });
    contractVersionUpdateMany.mockResolvedValue({ count: 1 });
  });

  it('rehashes the managed source, validates AI output, and stores versioned JSON', async () => {
    const result = await service.extractContractVersion(contractId, versionId, ownerId);

    expect(downloadDocument).toHaveBeenCalledWith('KLTN/contracts/source');
    expect(extractDocument).toHaveBeenCalledWith(
      fileBuffer,
      'application/pdf',
      `contract-version-${versionId}`,
    );
    expect(contractVersionUpdateMany).toHaveBeenCalledWith(
      expect.objectContaining({
        where: expect.objectContaining({
          id: versionId,
          contractId,
          fileHash,
          extractionRevision: 0,
          contract: { createdBy: ownerId, status: ContractStatus.DRAFT, archivedAt: null },
        }),
        data: {
          extractedData: expect.objectContaining({
            schemaVersion: CONTRACT_EXTRACTION_SCHEMA_VERSION,
            sourceVersionId: versionId,
            sourceFileHash: fileHash,
            provider: 'gemini',
            data: expect.objectContaining({ documentTitle: 'Hợp đồng dịch vụ' }),
          }),
          extractionRevision: { increment: 1 },
        },
      }),
    );
    expect(auditLogCreate).toHaveBeenCalledWith({
      data: expect.objectContaining({
        entityType: 'CONTRACT_VERSION',
        entityId: versionId,
        action: 'CONTRACT_AI_EXTRACTION_SAVED',
        actorId: ownerId,
      }),
    });
    expect(result.cached).toBe(false);
    expect(result.data.totalValue).toBe('100000000');
    expect(result.disclaimer).toBe(CONTRACT_EXTRACTION_DISCLAIMER);
  });

  it('returns a valid matching cached extraction without another provider request', async () => {
    contractVersionFindFirst.mockResolvedValue({
      id: versionId,
      contractId,
      fileHash,
      filePublicId: 'KLTN/contracts/source',
      extractedData: {
        schemaVersion: CONTRACT_EXTRACTION_SCHEMA_VERSION,
        sourceVersionId: versionId,
        sourceFileHash: fileHash,
        provider: 'gemini',
        model: 'gemini-2.5-flash-001',
        extractedAt: '2026-09-15T00:00:00.000Z',
        data: extractedData,
      },
      extractionRevision: 1,
      contract: {
        id: contractId,
        status: ContractStatus.DRAFT,
      },
    });

    const result = await service.extractContractVersion(contractId, versionId, ownerId);

    expect(result.cached).toBe(true);
    expect(downloadDocument).not.toHaveBeenCalled();
    expect(extractDocument).not.toHaveBeenCalled();
    expect(contractVersionUpdateMany).not.toHaveBeenCalled();
  });

  it('does not expose whether a non-owned contract version exists', async () => {
    contractVersionFindFirst.mockResolvedValue(null);

    await expect(
      service.extractContractVersion(contractId, versionId, ownerId),
    ).rejects.toBeInstanceOf(NotFoundException);
  });

  it('rejects non-draft contracts and corrupted stored bytes', async () => {
    contractVersionFindFirst.mockResolvedValueOnce({
      id: versionId,
      contractId,
      fileHash,
      filePublicId: 'KLTN/contracts/source',
      extractedData: null,
      extractionRevision: 0,
      contract: {
        id: contractId,
        status: ContractStatus.PENDING_SIGNATURE,
      },
    });
    await expect(
      service.extractContractVersion(contractId, versionId, ownerId),
    ).rejects.toMatchObject({
      response: expect.objectContaining({ code: 'CONTRACT_NOT_EDITABLE' }),
    });

    downloadDocument.mockResolvedValueOnce(Buffer.from('%PDF-corrupted'));
    await expect(
      service.extractContractVersion(contractId, versionId, ownerId),
    ).rejects.toMatchObject({
      response: expect.objectContaining({ code: 'AI_SOURCE_FILE_HASH_MISMATCH' }),
    });
    expect(extractDocument).not.toHaveBeenCalled();
  });

  it('rejects AI output that does not pass the DTO schema', async () => {
    extractDocument.mockResolvedValue({ output: { summary: 'Incomplete' }, model: 'test-model' });

    await expect(
      service.extractContractVersion(contractId, versionId, ownerId),
    ).rejects.toBeInstanceOf(BadGatewayException);
    expect(contractVersionUpdateMany).not.toHaveBeenCalled();

    extractDocument.mockResolvedValue({ output: null, model: 'test-model' });
    await expect(
      service.extractContractVersion(contractId, versionId, ownerId),
    ).rejects.toBeInstanceOf(BadGatewayException);
  });

  it('does not persist stale output if the contract leaves draft state during extraction', async () => {
    contractVersionUpdateMany.mockResolvedValue({ count: 0 });

    await expect(
      service.extractContractVersion(contractId, versionId, ownerId),
    ).rejects.toBeInstanceOf(ConflictException);
  });
});
