import { NotFoundException, ServiceUnavailableException } from '@nestjs/common';
import { jest } from '@jest/globals';
import { PrismaService } from '../database/prisma.service.js';
import { AnchorStatus } from '../generated/prisma/enums.js';
import type { PdfSignatureVerificationDto } from '../modules/digital-signature/dto/pdf-signature-verification.dto.js';
import {
  pdfSignaturesVerdict,
  type PdfSignatureVerificationService,
} from '../modules/digital-signature/verify/pdf-signature-verification.service.js';
import { HashingService } from '../modules/hashing/hashing.service.js';
import { BlockchainService } from './blockchain.service.js';
import { BlockchainEvidenceError } from './blockchain-evidence.error.js';
import { MerkleService } from './merkle.service.js';
import { VerificationService } from './verification.service.js';

describe('VerificationService', () => {
  const ownerId = '99531505-b049-4b54-b4b8-92e51f8d19a3';
  const contractId = 'a5e53598-ce1c-47b4-9f28-19c7d14d2a55';
  const contractVersionId = '723c9c97-c97d-4b8f-8a38-9d9365b21bc7';
  const appendixId = '9d759a6e-2f79-4a92-a4cf-98471f222609';
  const finalArtifactId = '5c06a127-d407-492b-a580-f9cf94d1d351';
  const anchorBatchId = 'e701114f-efde-4834-8981-0a638d7fe2fb';
  const fileHash = `0x${'a'.repeat(64)}`;
  const txHash = `0x${'b'.repeat(64)}`;
  const executor = '0x0000000000000000000000000000000000000001';

  const contractVersionFindFirst = jest.fn();
  const appendixFindFirst = jest.fn();
  const finalArtifactFindFirst = jest.fn();
  const anchorItemFindFirst = jest.fn();
  const getAnchoredBatch = jest.fn();
  const getConfiguredIdentity = jest.fn();
  const isTrustedExecutor = jest.fn();
  const prisma = {
    contractVersion: { findFirst: contractVersionFindFirst },
    appendix: { findFirst: appendixFindFirst },
    finalSignedArtifact: { findFirst: finalArtifactFindFirst },
    anchorItem: { findFirst: anchorItemFindFirst },
  } as unknown as PrismaService;
  const blockchainService = {
    refreshRuntimeIdentity: async () => undefined,
    getAnchoredBatch,
    getConfiguredIdentity,
    isTrustedExecutor,
  } as unknown as BlockchainService;
  const hashingService = new HashingService();
  const service = new VerificationService(
    prisma,
    new MerkleService(),
    blockchainService,
    hashingService,
  );

  beforeEach(() => {
    jest.clearAllMocks();
    getConfiguredIdentity.mockReturnValue({ chainId: null, contractAddress: null });
    isTrustedExecutor.mockImplementation(
      (address: string) => address.toLowerCase() === executor.toLowerCase(),
    );
    contractVersionFindFirst.mockResolvedValue({
      id: contractVersionId,
      contractId,
      fileHash,
    });
    appendixFindFirst.mockResolvedValue({
      id: appendixId,
      contractId,
      fileHash,
    });
    finalArtifactFindFirst.mockResolvedValue({
      id: finalArtifactId,
      contractId,
      appendixId: null,
      fileHash,
    });
    anchorItemFindFirst.mockResolvedValue({
      leafHash: fileHash,
      merkleProof: [],
      batch: {
        id: anchorBatchId,
        merkleRoot: fileHash,
        txHash,
        chainId: null,
        contractAddress: null,
      },
    });
    getAnchoredBatch.mockResolvedValue({
      batchId: 7n,
      merkleRoot: fileHash,
      timestamp: 1_789_142_400n,
      executor,
    });
  });

  it('reports historical local evidence separately when the configured RPC is Amoy', async () => {
    getConfiguredIdentity.mockReturnValue({
      chainId: 80002n,
      contractAddress: '0x0000000000000000000000000000000000000010',
    });
    anchorItemFindFirst.mockResolvedValueOnce(null).mockResolvedValueOnce({
      leafHash: fileHash,
      merkleProof: [],
      batch: {
        id: anchorBatchId,
        merkleRoot: fileHash,
        txHash,
        chainId: 31337n,
        contractAddress: '0x0000000000000000000000000000000000000020',
        requiredConfirmations: 1,
      },
    });
    const result = await service.verifyContractVersion(contractVersionId, ownerId);
    expect(result).toMatchObject({
      verified: false,
      blockchainStatus: 'NETWORK_MISMATCH',
      chainId: '31337',
      configuredChainId: '80002',
    });
    expect(result.checks).toMatchObject({
      fileHashMatchesAnchor: true,
      merkleProofValid: true,
      onChainRootMatches: null,
    });
    expect(getAnchoredBatch).not.toHaveBeenCalled();
    expect(anchorItemFindFirst).toHaveBeenNthCalledWith(
      1,
      expect.objectContaining({
        where: expect.objectContaining({ batch: expect.objectContaining({ chainId: 80002n }) }),
      }),
    );
  });

  it('looks for the current Hardhat run and does not verify fallback history against that run', async () => {
    const current = `0x${'c'.repeat(64)}`;
    const historical = `0x${'d'.repeat(64)}`;
    const registry = '0x0000000000000000000000000000000000000010';
    getConfiguredIdentity.mockReturnValue({
      chainId: 31337n,
      chainInstanceId: current,
      contractAddress: registry,
    });
    anchorItemFindFirst.mockResolvedValueOnce(null).mockResolvedValueOnce({
      leafHash: fileHash,
      merkleProof: [],
      batch: {
        id: anchorBatchId,
        merkleRoot: fileHash,
        txHash,
        chainId: 31337n,
        chainInstanceId: historical,
        contractAddress: registry,
        requiredConfirmations: 1,
      },
    });
    getAnchoredBatch.mockRejectedValueOnce(
      new BlockchainEvidenceError('DEPLOYMENT_MISMATCH', 'Old Hardhat run.'),
    );
    await expect(service.verifyContractVersion(contractVersionId, ownerId)).resolves.toMatchObject({
      verified: false,
      blockchainStatus: 'DEPLOYMENT_MISMATCH',
    });
    expect(anchorItemFindFirst).toHaveBeenNthCalledWith(
      1,
      expect.objectContaining({
        where: expect.objectContaining({
          batch: expect.objectContaining({ chainInstanceId: current }),
        }),
      }),
    );
    expect(getAnchoredBatch).toHaveBeenCalledWith(
      txHash,
      expect.objectContaining({ chainInstanceId: historical }),
    );
  });

  it.each([
    'NETWORK_MISMATCH',
    'PENDING_CONFIRMATIONS',
    'TRANSACTION_REVERTED',
    'EVIDENCE_MISMATCH',
  ] as const)(
    'keeps the specific blockchain reason %s without claiming the file hash failed',
    async (code) => {
      getAnchoredBatch.mockRejectedValue(
        new BlockchainEvidenceError(code, 'Specific evidence condition'),
      );
      const result = await service.verifyContractVersion(contractVersionId, ownerId);
      expect(result.blockchainStatus).toBe(code);
      expect(result.verified).toBe(false);
      expect(result.checks.fileHashMatchesAnchor).toBe(true);
      expect(result.checks.onChainRootMatches).toBeNull();
    },
  );

  it('verifies the frozen version across the database, Merkle proof, and blockchain', async () => {
    const result = await service.verifyContractVersion(contractVersionId, ownerId);

    expect(contractVersionFindFirst).toHaveBeenCalledWith({
      where: {
        id: contractVersionId,
        contract: { createdBy: ownerId, signingVersionId: contractVersionId },
      },
      select: { id: true, contractId: true, fileHash: true },
    });
    expect(anchorItemFindFirst).toHaveBeenCalledWith(
      expect.objectContaining({
        where: {
          contractVersionId,
          batch: { status: AnchorStatus.CONFIRMED },
        },
      }),
    );
    expect(getAnchoredBatch).toHaveBeenCalledWith(txHash, {
      chainId: null,
      chainInstanceId: null,
      contractAddress: null,
    });
    expect(result).toEqual({
      verified: true,
      blockchainStatus: 'VERIFIED',
      chainId: null,
      configuredChainId: null,
      contractAddress: null,
      contractId,
      contractVersionId,
      anchorBatchId,
      fileHash,
      uploadedFileHash: null,
      merkleRoot: fileHash,
      txHash,
      chainBatchId: '7',
      chainTimestamp: '1789142400',
      executor,
      checks: {
        uploadedFileMatchesVersion: null,
        fileHashMatchesAnchor: true,
        merkleProofValid: true,
        transactionConfirmed: true,
        onChainRootMatches: true,
        executorTrusted: true,
      },
    });
  });

  it('hashes an uploaded document and verifies the actual bytes against the anchor', async () => {
    const fileBuffer = Buffer.from('%PDF-1.7 frozen contract');
    const uploadedFileHash = hashingService.hashBuffer(fileBuffer);
    contractVersionFindFirst.mockResolvedValue({
      id: contractVersionId,
      contractId,
      fileHash: uploadedFileHash,
    });
    anchorItemFindFirst.mockResolvedValue({
      leafHash: uploadedFileHash,
      merkleProof: [],
      batch: {
        id: anchorBatchId,
        merkleRoot: uploadedFileHash,
        txHash,
        chainId: null,
        contractAddress: null,
      },
    });
    getAnchoredBatch.mockResolvedValue({
      batchId: 7n,
      merkleRoot: uploadedFileHash,
      timestamp: 1_789_142_400n,
      executor,
    });

    const result = await service.verifyContractVersionFile(contractVersionId, ownerId, fileBuffer);

    expect(result.verified).toBe(true);
    expect(result.uploadedFileHash).toBe(uploadedFileHash);
    expect(result.checks.uploadedFileMatchesVersion).toBe(true);
    expect(result.checks.merkleProofValid).toBe(true);
  });

  it('returns an invalid result when uploaded document bytes do not match the version', async () => {
    const fileBuffer = Buffer.from('%PDF-1.7 tampered contract');

    const result = await service.verifyContractVersionFile(contractVersionId, ownerId, fileBuffer);

    expect(result.verified).toBe(false);
    expect(result.uploadedFileHash).toBe(hashingService.hashBuffer(fileBuffer));
    expect(result.checks.uploadedFileMatchesVersion).toBe(false);
    expect(result.checks.merkleProofValid).toBe(false);
  });

  it('verifies an owned appendix across the database, Merkle proof, and blockchain', async () => {
    const result = await service.verifyAppendix(appendixId, ownerId);

    expect(appendixFindFirst).toHaveBeenCalledWith({
      where: { id: appendixId, contract: { createdBy: ownerId } },
      select: { id: true, contractId: true, fileHash: true },
    });
    expect(anchorItemFindFirst).toHaveBeenCalledWith(
      expect.objectContaining({
        where: {
          appendixId,
          batch: { status: AnchorStatus.CONFIRMED },
        },
      }),
    );
    expect(result).toEqual({
      verified: true,
      blockchainStatus: 'VERIFIED',
      chainId: null,
      configuredChainId: null,
      contractAddress: null,
      contractId,
      appendixId,
      anchorBatchId,
      fileHash,
      uploadedFileHash: null,
      merkleRoot: fileHash,
      txHash,
      chainBatchId: '7',
      chainTimestamp: '1789142400',
      executor,
      checks: {
        uploadedFileMatchesAppendix: null,
        fileHashMatchesAnchor: true,
        merkleProofValid: true,
        transactionConfirmed: true,
        onChainRootMatches: true,
        executorTrusted: true,
      },
    });
  });

  it('hashes uploaded appendix bytes and verifies them against the anchor', async () => {
    const fileBuffer = Buffer.from('%PDF-1.7 signed appendix');
    const uploadedFileHash = hashingService.hashBuffer(fileBuffer);
    appendixFindFirst.mockResolvedValue({
      id: appendixId,
      contractId,
      fileHash: uploadedFileHash,
    });
    anchorItemFindFirst.mockResolvedValue({
      leafHash: uploadedFileHash,
      merkleProof: [],
      batch: {
        id: anchorBatchId,
        merkleRoot: uploadedFileHash,
        txHash,
        chainId: null,
        contractAddress: null,
      },
    });
    getAnchoredBatch.mockResolvedValue({
      batchId: 7n,
      merkleRoot: uploadedFileHash,
      timestamp: 1_789_142_400n,
      executor,
    });

    const result = await service.verifyAppendixFile(appendixId, ownerId, fileBuffer);

    expect(result.verified).toBe(true);
    expect(result.uploadedFileHash).toBe(uploadedFileHash);
    expect(result.checks.uploadedFileMatchesAppendix).toBe(true);
    expect(result.checks.merkleProofValid).toBe(true);
  });

  it('returns an invalid result when uploaded appendix bytes have been modified', async () => {
    const fileBuffer = Buffer.from('%PDF-1.7 modified appendix');

    const result = await service.verifyAppendixFile(appendixId, ownerId, fileBuffer);

    expect(result.verified).toBe(false);
    expect(result.uploadedFileHash).toBe(hashingService.hashBuffer(fileBuffer));
    expect(result.checks.uploadedFileMatchesAppendix).toBe(false);
    expect(result.checks.merkleProofValid).toBe(false);
  });

  it('does not expose appendices outside the owner contract relation', async () => {
    appendixFindFirst.mockResolvedValue(null);

    await expect(service.verifyAppendix(appendixId, ownerId)).rejects.toBeInstanceOf(
      NotFoundException,
    );
    expect(anchorItemFindFirst).not.toHaveBeenCalled();
    expect(getAnchoredBatch).not.toHaveBeenCalled();
  });

  it('verifies the canonical final signed PDF through its dedicated anchor item', async () => {
    const result = await service.verifyFinalArtifact(finalArtifactId, ownerId);

    expect(finalArtifactFindFirst).toHaveBeenCalledWith({
      where: {
        id: finalArtifactId,
        OR: [
          { contract: { createdBy: ownerId } },
          { appendix: { contract: { createdBy: ownerId } } },
        ],
      },
      select: { id: true, contractId: true, appendixId: true, fileHash: true },
    });
    expect(anchorItemFindFirst).toHaveBeenCalledWith(
      expect.objectContaining({
        where: {
          finalArtifactId,
          batch: { status: AnchorStatus.CONFIRMED },
        },
      }),
    );
    expect(result).toEqual(
      expect.objectContaining({
        verified: true,
        finalArtifactId,
        targetType: 'CONTRACT',
        documentId: contractId,
        checks: expect.objectContaining({ uploadedFileMatchesArtifact: null }),
      }),
    );
  });

  describe('uploaded final PDFs with PAdES signatures', () => {
    const pdfBytes = Buffer.from('%PDF-1.7 signed final artifact');
    const pdfHash = hashingService.hashBuffer(pdfBytes);
    const report = (
      overrides: Partial<PdfSignatureVerificationDto>,
    ): PdfSignatureVerificationDto => ({
      trustAnchorAvailable: true,
      parsable: true,
      signatureCount: 2,
      allSignaturesValid: true,
      modifiedAfterLastSignature: false,
      signatures: [],
      error: null,
      ...overrides,
    });
    const verifyPdf = jest.fn<(pdf: Buffer) => Promise<PdfSignatureVerificationDto>>();
    const signatureAwareService = new VerificationService(
      prisma,
      new MerkleService(),
      blockchainService,
      hashingService,
      { verify: verifyPdf } as unknown as PdfSignatureVerificationService,
    );

    beforeEach(() => {
      finalArtifactFindFirst.mockResolvedValue({
        id: finalArtifactId,
        contractId,
        appendixId: null,
        fileHash: pdfHash,
      });
      anchorItemFindFirst.mockResolvedValue({
        leafHash: pdfHash,
        merkleProof: [],
        batch: {
          id: anchorBatchId,
          merkleRoot: pdfHash,
          txHash,
          chainId: null,
          contractAddress: null,
        },
      });
      getAnchoredBatch.mockResolvedValue({
        batchId: 7n,
        merkleRoot: pdfHash,
        timestamp: 1_789_142_400n,
        executor,
      });
    });

    it('verifies when the anchored bytes carry valid signatures', async () => {
      verifyPdf.mockResolvedValue(report({}));
      const result = await signatureAwareService.verifyFinalArtifactFile(
        finalArtifactId,
        ownerId,
        pdfBytes,
      );
      expect(verifyPdf).toHaveBeenCalledWith(pdfBytes);
      expect(result.verified).toBe(true);
      expect(result.checks.pdfSignaturesValid).toBe(true);
      expect(result.pdfSignatures?.signatureCount).toBe(2);
    });

    it('fails verification when a signature is broken even though the hash matches', async () => {
      verifyPdf.mockResolvedValue(report({ allSignaturesValid: false }));
      const result = await signatureAwareService.verifyFinalArtifactFile(
        finalArtifactId,
        ownerId,
        pdfBytes,
      );
      expect(result.checks.uploadedFileMatchesArtifact).toBe(true);
      expect(result.checks.pdfSignaturesValid).toBe(false);
      expect(result.verified).toBe(false);
    });
  });

  it('derives the signature verdict: none for unsigned PDFs, false after post-signing edits', () => {
    const base = {
      trustAnchorAvailable: true,
      parsable: true,
      signatureCount: 1,
      allSignaturesValid: true,
      modifiedAfterLastSignature: false,
      signatures: [],
      error: null,
    };
    expect(pdfSignaturesVerdict(null)).toBeNull();
    expect(
      pdfSignaturesVerdict({ ...base, signatureCount: 0, allSignaturesValid: false }),
    ).toBeNull();
    expect(pdfSignaturesVerdict(base)).toBe(true);
    expect(pdfSignaturesVerdict({ ...base, modifiedAfterLastSignature: true })).toBe(false);
    expect(pdfSignaturesVerdict({ ...base, parsable: false, signatureCount: 0 })).toBe(false);
    // A server without the demo root cannot judge signers: not a failure of the file.
    const intact = {
      ...base,
      allSignaturesValid: false,
      signatures: [{ integrityValid: true } as PdfSignatureVerificationDto['signatures'][number]],
    };
    expect(pdfSignaturesVerdict({ ...intact, trustAnchorAvailable: false })).toBeNull();
    expect(
      pdfSignaturesVerdict({
        ...intact,
        trustAnchorAvailable: false,
        signatures: [
          { integrityValid: false } as PdfSignatureVerificationDto['signatures'][number],
        ],
      }),
    ).toBe(false);
  });

  it('fails the signature verdict when an embedded RFC 3161 time-stamp is invalid', () => {
    const signature = (timestampValid: boolean | null) =>
      ({ integrityValid: true, chainTrusted: true, timestampValid }) as PdfSignatureVerificationDto['signatures'][number];
    const base = {
      trustAnchorAvailable: true,
      parsable: true,
      signatureCount: 2,
      allSignaturesValid: true,
      modifiedAfterLastSignature: false,
      error: null,
    };
    expect(pdfSignaturesVerdict({ ...base, signatures: [signature(true), signature(true)] })).toBe(
      true,
    );
    // PAdES B-B signatures carry no time-stamp and are still accepted.
    expect(pdfSignaturesVerdict({ ...base, signatures: [signature(null), signature(null)] })).toBe(
      true,
    );
    expect(
      pdfSignaturesVerdict({ ...base, signatures: [signature(true), signature(false)] }),
    ).toBe(false);
  });

  it('rejects an image submitted to final-PDF verification before querying private metadata', async () => {
    await expect(
      service.verifyFinalArtifactFile(finalArtifactId, ownerId, Buffer.from([0xff, 0xd8, 0xff])),
    ).rejects.toMatchObject({
      response: expect.objectContaining({ code: 'FINAL_ARTIFACT_FILE_TYPE_UNSUPPORTED' }),
    });
    expect(finalArtifactFindFirst).not.toHaveBeenCalled();
  });

  it('rejects an appendix without a confirmed anchor', async () => {
    anchorItemFindFirst.mockResolvedValue(null);

    await expect(service.verifyAppendix(appendixId, ownerId)).rejects.toMatchObject({
      response: expect.objectContaining({ code: 'APPENDIX_ANCHOR_NOT_FOUND' }),
    });
    expect(getAnchoredBatch).not.toHaveBeenCalled();
  });

  it('rejects unsupported uploaded file contents before querying the database', async () => {
    await expect(
      service.verifyContractVersionFile(
        contractVersionId,
        ownerId,
        Buffer.from('plain text is not a supported document'),
      ),
    ).rejects.toMatchObject({
      response: expect.objectContaining({
        code: 'DOCUMENT_FILE_TYPE_UNSUPPORTED',
      }),
    });
    expect(contractVersionFindFirst).not.toHaveBeenCalled();
  });

  it('does not expose versions outside the owner frozen signing relation', async () => {
    contractVersionFindFirst.mockResolvedValue(null);

    await expect(service.verifyContractVersion(contractVersionId, ownerId)).rejects.toBeInstanceOf(
      NotFoundException,
    );
    expect(anchorItemFindFirst).not.toHaveBeenCalled();
    expect(getAnchoredBatch).not.toHaveBeenCalled();
  });

  it('rejects a frozen version without a confirmed anchor', async () => {
    anchorItemFindFirst.mockResolvedValue(null);

    await expect(service.verifyContractVersion(contractVersionId, ownerId)).rejects.toMatchObject({
      response: expect.objectContaining({
        code: 'CONTRACT_VERSION_ANCHOR_NOT_FOUND',
      }),
    });
    expect(getAnchoredBatch).not.toHaveBeenCalled();
  });

  it('returns an invalid result for a malformed stored proof', async () => {
    anchorItemFindFirst.mockResolvedValue({
      leafHash: fileHash,
      merkleProof: [{ hash: fileHash, position: 'above' }],
      batch: {
        id: anchorBatchId,
        merkleRoot: fileHash,
        txHash,
        chainId: null,
        contractAddress: null,
      },
    });

    const result = await service.verifyContractVersion(contractVersionId, ownerId);

    expect(result.verified).toBe(false);
    expect(result.checks.merkleProofValid).toBe(false);
  });

  it('returns an invalid result when the transaction has no matching anchor event', async () => {
    getAnchoredBatch.mockResolvedValue(null);

    const result = await service.verifyContractVersion(contractVersionId, ownerId);

    expect(result.verified).toBe(false);
    expect(result.chainBatchId).toBeNull();
    expect(result.checks.transactionConfirmed).toBe(false);
    expect(result.checks.onChainRootMatches).toBeNull();
    expect(result.blockchainStatus).toBe('TRANSACTION_NOT_FOUND');
  });

  it('returns an invalid result when the root stored on-chain is different', async () => {
    getAnchoredBatch.mockResolvedValue({
      batchId: 7n,
      merkleRoot: `0x${'c'.repeat(64)}`,
      timestamp: 1_789_142_400n,
      executor,
    });

    const result = await service.verifyContractVersion(contractVersionId, ownerId);

    expect(result.verified).toBe(false);
    expect(result.checks.transactionConfirmed).toBe(true);
    expect(result.checks.onChainRootMatches).toBe(false);
  });

  it('rejects an anchor written by a wallet that is not a published service wallet', async () => {
    getAnchoredBatch.mockResolvedValue({
      batchId: 7n,
      merkleRoot: fileHash,
      timestamp: 1_789_142_400n,
      executor: '0x00000000000000000000000000000000000000ff',
    });

    const result = await service.verifyContractVersion(contractVersionId, ownerId);

    expect(result.verified).toBe(false);
    expect(result.blockchainStatus).toBe('EXECUTOR_MISMATCH');
    expect(result.checks).toMatchObject({
      transactionConfirmed: true,
      onChainRootMatches: true,
      executorTrusted: false,
    });
  });

  it('accepts an anchor from the published service wallet', async () => {
    const result = await service.verifyContractVersion(contractVersionId, ownerId);

    expect(result.verified).toBe(true);
    expect(result.blockchainStatus).toBe('VERIFIED');
    expect(result.checks.executorTrusted).toBe(true);
  });

  it('reports blockchain RPC failures separately from invalid documents', async () => {
    getAnchoredBatch.mockRejectedValue(new Error('RPC unavailable'));

    await expect(service.verifyContractVersion(contractVersionId, ownerId)).rejects.toBeInstanceOf(
      ServiceUnavailableException,
    );
  });
});
