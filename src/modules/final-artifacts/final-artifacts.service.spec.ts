import { jest } from '@jest/globals';
import { PrismaService } from '../../database/prisma.service.js';
import { SignerStatus, SigningAuthorizationMethod } from '../../generated/prisma/enums.js';
import { HashingService } from '../hashing/hashing.service.js';
import { CloudinaryService } from '../users/cloudinary.service.js';
import { FinalArtifactsService } from './final-artifacts.service.js';
import { FinalPdfService } from './final-pdf.service.js';

describe('FinalArtifactsService', () => {
  const contractId = 'bc8d6683-3a11-43aa-9f65-60b6172defa4';
  const ownerId = '3d5cf260-d910-4ef8-8aef-a86f2c2ae317';
  const signerId = '89e77018-11c7-4306-9df2-e2e2b50bc010';
  const sourceBytes = Buffer.from('%PDF-1.7 source');
  const signatureBytes = Buffer.from([0xff, 0xd8, 0xff, 0xd9]);
  const finalBytes = Buffer.from('%PDF-1.7 final signed');
  const hashingService = new HashingService();
  const sourceFileHash = hashingService.hashBuffer(sourceBytes);
  const signatureImageHash = hashingService.hashBuffer(signatureBytes);
  const finalFileHash = hashingService.hashBuffer(finalBytes);
  const generatedAt = new Date('2026-09-15T00:00:00.000Z');

  const contractFindFirst = jest.fn();
  const contractUpdateMany = jest.fn();
  const artifactCreate = jest.fn();
  const auditCreate = jest.fn();
  const transaction = jest.fn(async (callback: (client: unknown) => Promise<unknown>) =>
    callback({
      finalSignedArtifact: { create: artifactCreate },
      auditLog: { create: auditCreate },
    }),
  );
  const prisma = {
    contract: { findFirst: contractFindFirst, updateMany: contractUpdateMany },
    finalSignedArtifact: { findFirst: jest.fn() },
    $transaction: transaction,
  } as unknown as PrismaService;
  const downloadDocument = jest.fn();
  const downloadSignatureImage = jest.fn();
  const uploadFinalArtifact = jest.fn();
  const deleteDocument = jest.fn();
  const cloudinaryService = {
    downloadDocument,
    downloadSignatureImage,
    uploadFinalArtifact,
    deleteDocument,
  } as unknown as CloudinaryService;
  const createPdf = jest.fn();
  const finalPdfService = { create: createPdf } as unknown as FinalPdfService;
  const service = new FinalArtifactsService(
    prisma,
    cloudinaryService,
    hashingService,
    finalPdfService,
  );

  beforeEach(() => {
    jest.clearAllMocks();
    jest.useFakeTimers().setSystemTime(generatedAt);
    contractUpdateMany.mockResolvedValue({ count: 1 });
    contractFindFirst.mockResolvedValue({
      id: contractId,
      code: 'HD-001',
      title: 'Contract',
      createdBy: ownerId,
      signingVersion: {
        fileHash: sourceFileHash,
        filePublicId: 'KLTN/contracts/source.pdf',
      },
      finalArtifact: null,
      signers: [
        {
          status: SignerStatus.SIGNED,
          evidence: {
            id: '92baf352-70ae-4b9b-a89c-ef2910bfa1c5',
            signerId,
            sourceDocumentHash: sourceFileHash,
            signatureImageHash,
            signaturePublicId: 'KLTN/signatures/signer',
            authorizationMethod: SigningAuthorizationMethod.ACCOUNT_SESSION,
            consentedAt: generatedAt,
            ipAddress: '127.0.0.1',
            userAgent: 'Jest',
            createdAt: generatedAt,
            signer: {
              fullName: 'Signer',
              email: 'signer@example.com',
              signerRole: 'Party A',
              signedAt: generatedAt,
              status: SignerStatus.SIGNED,
            },
          },
        },
      ],
    });
    downloadDocument.mockResolvedValue(sourceBytes);
    downloadSignatureImage.mockResolvedValue(signatureBytes);
    createPdf.mockResolvedValue(finalBytes);
    uploadFinalArtifact.mockResolvedValue({
      secure_url: 'https://res.cloudinary.com/demo/raw/upload/final.pdf',
      public_id: 'KLTN/final-artifacts/final.pdf',
    });
    artifactCreate.mockImplementation(({ data }: { data: Record<string, unknown> }) => ({
      ...data,
      appendixId: null,
      formatVersion: 'SIGNED_PDF_V1',
      createdAt: generatedAt,
    }));
  });

  afterEach(() => jest.useRealTimers());

  it('verifies stored inputs, embeds evidence, uploads and persists one final artifact', async () => {
    const result = await service.generateForContract(contractId, ownerId);

    expect(downloadDocument).toHaveBeenCalledWith('KLTN/contracts/source.pdf');
    expect(downloadSignatureImage).toHaveBeenCalledWith('KLTN/signatures/signer');
    expect(createPdf).toHaveBeenCalledWith(
      expect.objectContaining({
        documentType: 'CONTRACT',
        sourceFileHash,
        sourceBytes,
        signatures: [
          expect.objectContaining({
            signerId,
            signatureImageHash,
            signatureBytes,
          }),
        ],
      }),
    );
    expect(uploadFinalArtifact).toHaveBeenCalledWith(
      finalBytes,
      expect.stringMatching(/^HD-001-[0-9a-f-]+\.pdf$/),
    );
    expect(artifactCreate).toHaveBeenCalledWith(
      expect.objectContaining({
        data: expect.objectContaining({
          contractId,
          sourceFileHash,
          fileHash: finalFileHash,
          filePublicId: 'KLTN/final-artifacts/final.pdf',
        }),
      }),
    );
    expect(auditCreate).toHaveBeenCalled();
    expect(result.fileHash).toBe(finalFileHash);
    expect(result.evidence).toHaveLength(1);

    const pdfInput = createPdf.mock.calls[0]?.[0] as unknown as {
      evidenceManifest: Buffer;
    };
    const manifestText = pdfInput.evidenceManifest.toString('utf8');
    const manifest = JSON.parse(manifestText) as {
      signers: Array<{ requestContextHash: string }>;
    };
    expect(manifest.signers[0].requestContextHash).toMatch(/^0x[0-9a-f]{64}$/);
    expect(manifestText).not.toContain('127.0.0.1');
    expect(manifestText).not.toContain('Jest');
  });

  it('rejects changed stored source bytes before generating or uploading a PDF', async () => {
    downloadDocument.mockResolvedValue(Buffer.from('%PDF-1.7 tampered'));

    await expect(service.generateForContract(contractId, ownerId)).rejects.toMatchObject({
      response: expect.objectContaining({
        code: 'SOURCE_DOCUMENT_HASH_MISMATCH',
      }),
    });
    expect(createPdf).not.toHaveBeenCalled();
    expect(uploadFinalArtifact).not.toHaveBeenCalled();
    expect(contractUpdateMany).toHaveBeenNthCalledWith(1, {
      where: { id: contractId },
      data: expect.objectContaining({
        finalizationStatus: 'PROCESSING',
        finalizationAttempts: { increment: 1 },
      }),
    });
    expect(contractUpdateMany).toHaveBeenLastCalledWith({
      where: { id: contractId },
      data: expect.objectContaining({
        finalizationStatus: 'FAILED',
        finalizationError: expect.any(String),
      }),
    });
  });
});
