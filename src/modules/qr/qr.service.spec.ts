import { createHash } from 'node:crypto';
import { NotFoundException } from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import { jest } from '@jest/globals';
import { VerificationService } from '../../blockchain/verification.service.js';
import { BlockchainService } from '../../blockchain/blockchain.service.js';
import { MerkleService } from '../../blockchain/merkle.service.js';
import { PrismaService } from '../../database/prisma.service.js';
import { AnchorStatus } from '../../generated/prisma/enums.js';
import { HashingService } from '../hashing/hashing.service.js';
import { QrService } from './qr.service.js';

describe('QrService', () => {
  const ownerId = '99531505-b049-4b54-b4b8-92e51f8d19a3';
  const contractVersionId = '723c9c97-c97d-4b8f-8a38-9d9365b21bc7';
  const appendixId = '9d759a6e-2f79-4a92-a4cf-98471f222609';
  const finalArtifactId = '5c06a127-d407-492b-a580-f9cf94d1d351';
  const code = 'A'.repeat(43);
  const fileHash = `0x${'a'.repeat(64)}`;
  const merkleRoot = `0x${'b'.repeat(64)}`;
  const txHash = `0x${'c'.repeat(64)}`;
  const issuedAt = new Date('2026-09-12T04:00:00.000Z');

  const contractVersionFindFirst = jest.fn();
  const appendixFindFirst = jest.fn();
  const finalArtifactFindFirst = jest.fn();
  const publicVerificationUpsert = jest.fn();
  const publicVerificationFindUnique = jest.fn();
  const verifyAnchorIntegrity = jest.fn();
  const prisma = {
    contractVersion: { findFirst: contractVersionFindFirst },
    appendix: { findFirst: appendixFindFirst },
    finalSignedArtifact: { findFirst: finalArtifactFindFirst },
    publicVerification: {
      upsert: publicVerificationUpsert,
      findUnique: publicVerificationFindUnique,
    },
  } as unknown as PrismaService;
  const verificationService = { verifyAnchorIntegrity } as unknown as VerificationService;
  const hashingService = new HashingService();
  const configService = {
    get: jest.fn((_key: string, defaultValue: string) => defaultValue),
  } as unknown as ConfigService;
  const service = new QrService(prisma, verificationService, hashingService, configService);

  beforeEach(() => {
    jest.clearAllMocks();
    contractVersionFindFirst.mockResolvedValue({ id: contractVersionId });
    appendixFindFirst.mockResolvedValue({ id: appendixId });
    finalArtifactFindFirst.mockResolvedValue({ id: finalArtifactId });
    publicVerificationUpsert.mockResolvedValue({ updatedAt: issuedAt });
    publicVerificationFindUnique.mockResolvedValue({
      contractVersion: {
        id: contractVersionId,
        fileHash,
        versionNumber: 2,
        contract: { code: 'CTR-001', title: 'Service agreement' },
      },
      appendix: null,
    });
    verifyAnchorIntegrity.mockResolvedValue({
      verified: true,
      anchorBatchId: 'e701114f-efde-4834-8981-0a638d7fe2fb',
      fileHash,
      uploadedFileHash: null,
      merkleRoot,
      txHash,
      chainBatchId: '7',
      chainTimestamp: '1789142400',
      executor: '0x0000000000000000000000000000000000000001',
      checks: {
        uploadedFileMatchesStoredHash: null,
        fileHashMatchesAnchor: true,
        merkleProofValid: true,
        transactionConfirmed: true,
        onChainRootMatches: true,
      },
    });
  });

  it('issues an opaque contract-version code and stores only its SHA-256 hash', async () => {
    const result = await service.issueContractVersionCode(contractVersionId, ownerId);
    const expectedHash = createHash('sha256').update(result.verificationCode).digest('hex');

    expect(contractVersionFindFirst).toHaveBeenCalledWith({
      where: {
        id: contractVersionId,
        contract: { createdBy: ownerId, signingVersionId: contractVersionId },
        anchorItems: { some: { batch: { status: AnchorStatus.CONFIRMED } } },
      },
      select: { id: true },
    });
    expect(result.verificationCode).toMatch(/^[A-Za-z0-9_-]{43}$/);
    expect(result.verificationPath).toBe(`/api/v1/public/verification/${result.verificationCode}`);
    expect(result).toEqual(
      expect.objectContaining({ targetType: 'CONTRACT_VERSION', issuedAt: issuedAt.toISOString() }),
    );
    expect(publicVerificationUpsert).toHaveBeenCalledWith({
      where: { contractVersionId },
      update: { codeHash: expectedHash, createdBy: ownerId },
      create: { codeHash: expectedHash, contractVersionId, createdBy: ownerId },
      select: { updatedAt: true },
    });
    expect(publicVerificationUpsert.mock.calls[0]?.[0]).not.toEqual(
      expect.objectContaining({ verificationCode: result.verificationCode }),
    );
  });

  it('issues or rotates a code only for an owned anchored appendix', async () => {
    const result = await service.issueAppendixCode(appendixId, ownerId);

    expect(appendixFindFirst).toHaveBeenCalledWith({
      where: {
        id: appendixId,
        contract: { createdBy: ownerId },
        anchorItems: { some: { batch: { status: AnchorStatus.CONFIRMED } } },
      },
      select: { id: true },
    });
    expect(publicVerificationUpsert).toHaveBeenCalledWith(
      expect.objectContaining({ where: { appendixId } }),
    );
    expect(result.targetType).toBe('APPENDIX');
  });

  it('does not issue a code for a non-owned or unanchored target', async () => {
    contractVersionFindFirst.mockResolvedValue(null);

    await expect(
      service.issueContractVersionCode(contractVersionId, ownerId),
    ).rejects.toBeInstanceOf(NotFoundException);
    expect(publicVerificationUpsert).not.toHaveBeenCalled();
  });

  it('issues a separate final-PDF code only when the owner and final-artifact anchor match', async () => {
    const result = await service.issueFinalArtifactCode(finalArtifactId, ownerId);
    const expectedHash = createHash('sha256').update(result.verificationCode).digest('hex');
    expect(finalArtifactFindFirst).toHaveBeenCalledWith({
      where: {
        id: finalArtifactId,
        OR: [
          { contract: { createdBy: ownerId } },
          { appendix: { contract: { createdBy: ownerId } } },
        ],
        anchorItems: { some: { batch: { status: AnchorStatus.CONFIRMED } } },
      },
      select: { id: true },
    });
    expect(publicVerificationUpsert).toHaveBeenCalledWith({
      where: { finalArtifactId },
      update: { codeHash: expectedHash, createdBy: ownerId },
      create: { codeHash: expectedHash, finalArtifactId, createdBy: ownerId },
      select: { updatedAt: true },
    });
    expect(result.targetType).toBe('FINAL_ARTIFACT');
    expect(result.verificationCode).toMatch(/^[A-Za-z0-9_-]{43}$/);
  });

  it('does not publish a final PDF without an owned, confirmed final-artifact anchor', async () => {
    finalArtifactFindFirst.mockResolvedValue(null);
    await expect(service.issueFinalArtifactCode(finalArtifactId, ownerId)).rejects.toMatchObject({
      response: expect.objectContaining({ code: 'PUBLICATION_TARGET_NOT_FOUND' }),
    });
    expect(publicVerificationUpsert).not.toHaveBeenCalled();
  });

  it.each(['CONTRACT', 'APPENDIX'] as const)(
    'resolves public %s final-PDF metadata without exposing the file or signer records',
    async (type) => {
      publicVerificationFindUnique.mockResolvedValue({
        contractVersion: null,
        appendix: null,
        finalArtifact: {
          id: finalArtifactId,
          fileHash,
          contract:
            type === 'CONTRACT'
              ? {
                  code: 'CTR-001',
                  title: 'Service agreement',
                  signingVersion: { versionNumber: 2 },
                }
              : null,
          appendix:
            type === 'APPENDIX'
              ? {
                  code: 'APP-001',
                  title: 'Price appendix',
                  contract: { code: 'CTR-001' },
                }
              : null,
        },
      });
      const result = await service.verifyCode(code);
      expect(verifyAnchorIntegrity).toHaveBeenCalledWith(
        { finalArtifactId },
        fileHash,
        null,
        expect.any(String),
        'PUBLIC_VERIFICATION_ANCHOR_NOT_FOUND',
      );
      expect(result).toMatchObject({
        targetType: 'FINAL_ARTIFACT',
        contractCode: 'CTR-001',
        documentCode: type === 'CONTRACT' ? 'CTR-001' : 'APP-001',
        versionNumber: type === 'CONTRACT' ? 2 : null,
      });
      for (const privateField of [
        'finalArtifactId',
        'contractId',
        'appendixId',
        'fileUrl',
        'evidence',
        'anchorBatchId',
      ]) {
        expect(result).not.toHaveProperty(privateField);
      }
    },
  );

  it('keeps source QR uploads at 20 MiB while allowing final PDF uploads up to 50 MiB', async () => {
    const pdf = Buffer.alloc(21 * 1024 * 1024);
    pdf.write('%PDF-1.7');
    await expect(service.verifyCodeFile(code, pdf)).rejects.toMatchObject({
      response: expect.objectContaining({ code: 'DOCUMENT_FILE_TOO_LARGE' }),
    });
    publicVerificationFindUnique.mockResolvedValue({
      contractVersion: null,
      appendix: null,
      finalArtifact: {
        id: finalArtifactId,
        fileHash,
        contract: { code: 'CTR-001', title: 'Agreement', signingVersion: { versionNumber: 1 } },
        appendix: null,
      },
    });
    await expect(service.verifyCodeFile(code, pdf)).resolves.toMatchObject({
      targetType: 'FINAL_ARTIFACT',
    });
    await expect(
      service.verifyCodeFile(code, Buffer.from([0xff, 0xd8, 0xff])),
    ).rejects.toMatchObject({
      response: expect.objectContaining({ code: 'FINAL_ARTIFACT_FILE_TYPE_UNSUPPORTED' }),
    });
  });

  it.each([
    ['canonical final PDF', '%PDF-1.7 final evidence package', true],
    ['original source PDF', '%PDF-1.7 frozen source', false],
    ['modified final PDF', '%PDF-1.7 final evidence package changed', false],
  ] as const)(
    'checks actual Merkle inclusion for a %s through the public final-PDF code',
    async (_label, content, expected) => {
      const sourceHash = hashingService.hashBuffer(Buffer.from('%PDF-1.7 frozen source'));
      const finalHash = hashingService.hashBuffer(Buffer.from('%PDF-1.7 final evidence package'));
      const tree = new MerkleService().buildMerkleRoot([sourceHash, finalHash]);
      const finalLeaf = tree.items[1];
      const findAnchorItem = jest.fn().mockResolvedValue({
        leafHash: finalLeaf.leafHash,
        merkleProof: finalLeaf.merkleProof,
        batch: {
          id: 'batch-id',
          merkleRoot: tree.merkleRoot,
          txHash,
          chainId: null,
          contractAddress: null,
        },
      });
      const publicPrisma = {
        publicVerification: {
          findUnique: jest.fn().mockResolvedValue({
            contractVersion: null,
            appendix: null,
            finalArtifact: {
              id: finalArtifactId,
              fileHash: finalHash,
              contract: {
                code: 'CTR-001',
                title: 'Agreement',
                signingVersion: { versionNumber: 1 },
              },
              appendix: null,
            },
          }),
        },
        anchorItem: { findFirst: findAnchorItem },
      } as unknown as PrismaService;
      const blockchain = {
        refreshRuntimeIdentity: async () => undefined,
        getConfiguredIdentity: () => ({ chainId: null, contractAddress: null }),
        getAnchoredBatch: jest.fn().mockResolvedValue({
          batchId: 7n,
          merkleRoot: tree.merkleRoot,
          timestamp: 1789142400n,
          executor: '0x0000000000000000000000000000000000000001',
        }),
      } as unknown as BlockchainService;
      const publicService = new QrService(
        publicPrisma,
        new VerificationService(publicPrisma, new MerkleService(), blockchain, hashingService),
        hashingService,
        configService,
      );
      const result = await publicService.verifyCodeFile(code, Buffer.from(content));
      expect(findAnchorItem).toHaveBeenCalledWith(
        expect.objectContaining({
          where: { finalArtifactId, batch: { status: AnchorStatus.CONFIRMED } },
        }),
      );
      expect(result.verified).toBe(expected);
      expect(result.checks.uploadedFileMatchesDocument).toBe(expected);
      expect(result.checks.merkleProofValid).toBe(expected);
      expect(result.checks.onChainRootMatches).toBe(true);
    },
  );

  it('publicly verifies a contract version without exposing internal identifiers', async () => {
    const result = await service.verifyCode(code);
    const codeHash = createHash('sha256').update(code).digest('hex');

    expect(publicVerificationFindUnique).toHaveBeenCalledWith(
      expect.objectContaining({ where: { codeHash } }),
    );
    expect(verifyAnchorIntegrity).toHaveBeenCalledWith(
      { contractVersionId },
      fileHash,
      null,
      'The published document no longer has a confirmed anchor.',
      'PUBLIC_VERIFICATION_ANCHOR_NOT_FOUND',
    );
    expect(result).toEqual(
      expect.objectContaining({
        verified: true,
        targetType: 'CONTRACT_VERSION',
        contractCode: 'CTR-001',
        documentCode: 'CTR-001',
        title: 'Service agreement',
        versionNumber: 2,
      }),
    );
    expect(result).not.toHaveProperty('contractVersionId');
    expect(result).not.toHaveProperty('anchorBatchId');
  });

  it('hashes uploaded Appendix bytes before public blockchain verification', async () => {
    const fileBuffer = Buffer.from('%PDF-1.7 signed appendix');
    const uploadedFileHash = hashingService.hashBuffer(fileBuffer);
    publicVerificationFindUnique.mockResolvedValue({
      contractVersion: null,
      appendix: {
        id: appendixId,
        code: 'APP-001',
        title: 'Price appendix',
        fileHash,
        contract: { code: 'CTR-001' },
      },
    });
    verifyAnchorIntegrity.mockResolvedValue({
      verified: false,
      anchorBatchId: 'e701114f-efde-4834-8981-0a638d7fe2fb',
      fileHash,
      uploadedFileHash,
      merkleRoot,
      txHash,
      chainBatchId: '7',
      chainTimestamp: '1789142400',
      executor: null,
      checks: {
        uploadedFileMatchesStoredHash: false,
        fileHashMatchesAnchor: true,
        merkleProofValid: false,
        transactionConfirmed: true,
        onChainRootMatches: true,
      },
    });

    const result = await service.verifyCodeFile(code, fileBuffer);

    expect(verifyAnchorIntegrity).toHaveBeenCalledWith(
      { appendixId },
      fileHash,
      uploadedFileHash,
      expect.any(String),
      'PUBLIC_VERIFICATION_ANCHOR_NOT_FOUND',
    );
    expect(result).toEqual(
      expect.objectContaining({
        verified: false,
        targetType: 'APPENDIX',
        contractCode: 'CTR-001',
        documentCode: 'APP-001',
        title: 'Price appendix',
        versionNumber: null,
        uploadedFileHash,
      }),
    );
    expect(result.checks.uploadedFileMatchesDocument).toBe(false);
  });

  it('returns the same not-found response for malformed and unknown public codes', async () => {
    await expect(service.verifyCode('not-a-valid-code')).rejects.toMatchObject({
      response: expect.objectContaining({ code: 'PUBLIC_VERIFICATION_NOT_FOUND' }),
    });
    expect(publicVerificationFindUnique).not.toHaveBeenCalled();

    publicVerificationFindUnique.mockResolvedValue(null);
    await expect(service.verifyCode(code)).rejects.toMatchObject({
      response: expect.objectContaining({ code: 'PUBLIC_VERIFICATION_NOT_FOUND' }),
    });
    expect(verifyAnchorIntegrity).not.toHaveBeenCalled();
  });

  it('rejects unsupported uploads before looking up a public code', async () => {
    await expect(service.verifyCodeFile(code, Buffer.from('plain text'))).rejects.toMatchObject({
      response: expect.objectContaining({ code: 'DOCUMENT_FILE_TYPE_UNSUPPORTED' }),
    });
    expect(publicVerificationFindUnique).not.toHaveBeenCalled();
  });
});
