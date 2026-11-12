import { ConflictException, Inject, Injectable } from '@nestjs/common';
import { randomUUID } from 'node:crypto';
import type { Prisma } from '../../generated/prisma/client.js';
import { buildCadesDetachedSignature } from '../digital-signature/cms/cades-signed-data.builder.js';
import { embedCmsSignature, preparePdfSignature } from '../digital-signature/pdf/pades-pdf.js';
import {
  HASH_ALGORITHM_SHA256,
  SIGN_ALGORITHM_RSA_PKCS1,
  SIGNING_PROVIDER,
  type SigningAuthorizationContext,
  type SigningProvider,
  type SigningSubject,
} from '../digital-signature/signing-provider.interface.js';
import { TimestampService } from '../digital-signature/tsa/timestamp.service.js';
import { HashingService } from '../hashing/hashing.service.js';
import { CloudinaryService } from '../users/cloudinary.service.js';
import { FinalPdfService, signatureFieldName } from './final-pdf.service.js';

export interface SigningTarget {
  contractId: string;
  appendixId: string | null;
}

export interface PadesSignRequest {
  target: SigningTarget;
  signerId: string;
  signingTime: Date;
  signatureImage: Buffer;
  authorization: SigningAuthorizationContext;
  /** Collects every uploaded storage id so the caller can delete them if the transaction fails. */
  uploads: string[];
}

export interface PadesSignResult {
  revision: number;
  signatureFieldName: string;
  certificateSerial: string;
  signingCredentialId: string;
  padesLevel: 'B-B' | 'B-T';
  timestampAt: Date | null;
  signedRevisionHash: string;
}

const signingTimeFormat = new Intl.DateTimeFormat('vi-VN', {
  dateStyle: 'short',
  timeStyle: 'medium',
  timeZone: 'Asia/Ho_Chi_Minh',
});

export function documentKey(target: SigningTarget): string {
  return target.appendixId ? `APPENDIX:${target.appendixId}` : `CONTRACT:${target.contractId}`;
}

/**
 * Applies one signer's PAdES signature to the document's latest PDF revision.
 *
 * Callers must run this inside a transaction that already holds `lockDocument` for the target,
 * so concurrent signers of the same document produce a linear chain of incremental revisions.
 * Only the SigningProvider interface touches keys: swapping providers changes nothing here.
 */
@Injectable()
export class PadesSigningService {
  constructor(
    @Inject(SIGNING_PROVIDER) private readonly signingProvider: SigningProvider,
    private readonly finalPdfService: FinalPdfService,
    private readonly cloudinaryService: CloudinaryService,
    private readonly hashingService: HashingService,
    private readonly timestampService: TimestampService,
  ) {}

  /** Transaction-scoped lock that serializes PDF revisions of one document. */
  async lockDocument(tx: Prisma.TransactionClient, target: SigningTarget): Promise<void> {
    const key = `signed-pdf:${documentKey(target)}`;
    await tx.$queryRaw`SELECT 1 FROM pg_advisory_xact_lock(hashtextextended(${key}, 0))`;
  }

  async sign(tx: Prisma.TransactionClient, request: PadesSignRequest): Promise<PadesSignResult> {
    const signer = await tx.contractSigner.findUniqueOrThrow({
      where: { id: request.signerId },
      select: {
        id: true,
        fullName: true,
        email: true,
        userId: true,
        user: { select: { fullName: true, email: true } },
      },
    });
    const subject: SigningSubject = signer.userId
      ? {
          kind: 'REGISTERED_USER',
          userId: signer.userId,
          fullName: signer.user?.fullName ?? signer.fullName,
          email: signer.user?.email ?? signer.email,
        }
      : {
          kind: 'GUEST_SIGNER',
          signerId: signer.id,
          fullName: signer.fullName,
          email: signer.email,
        };
    const credentialId = await this.signingProvider.ensureCredential(subject);
    const credential = await this.signingProvider.getCredentialInfo(credentialId);

    const latest = await this.latestRevision(tx, request);
    const fieldName = signatureFieldName(signer.id);
    const imageType = this.hashingService.detectDocumentType(request.signatureImage);
    const prepared = await preparePdfSignature({
      pdf: latest.pdf,
      fieldName,
      signingTime: request.signingTime,
      signerName: subject.fullName,
      reason: 'Ký hợp đồng điện tử',
      location: 'Việt Nam',
      appearance: {
        image:
          imageType === 'PNG' || imageType === 'JPEG'
            ? { bytes: request.signatureImage, type: imageType }
            : undefined,
        lines: [
          `Ký số bởi: ${subject.fullName}`,
          `Thời điểm: ${signingTimeFormat.format(request.signingTime)} (GMT+7)`,
          `Số chứng thư: ${credential.serialNumber}`,
          'Chữ ký số dùng chứng thư do CA nội bộ cấp',
        ],
      },
    });
    const padesLevel = this.timestampService.padesLevel;
    let timestampAt: Date | null = null;
    const { cms } = await buildCadesDetachedSignature({
      contentDigest: prepared.digest,
      certificateChain: credential.certificateChain,
      signHash: async (hash) => {
        const sad = await this.signingProvider.authorize(
          credentialId,
          [hash],
          request.authorization,
        );
        const [signature] = await this.signingProvider.signHash(sad, [hash], {
          hashAlgorithmOid: HASH_ALGORITHM_SHA256,
          signAlgorithmOid: SIGN_ALGORITHM_RSA_PKCS1,
        });
        return signature;
      },
      timestamp:
        padesLevel === 'B-T'
          ? async (signatureValue) => {
              const stamped = await this.timestampService.timestampSignature(signatureValue);
              timestampAt = stamped.genTime;
              return stamped.token;
            }
          : undefined,
    });
    const signedPdf = embedCmsSignature(prepared, cms);
    const revision = latest.revision + 1;
    const stored = await this.storeRevision(
      tx,
      request,
      signedPdf,
      revision,
      latest.code,
      signer.id,
    );
    return {
      revision,
      signatureFieldName: fieldName,
      certificateSerial: credential.serialNumber,
      signingCredentialId: credentialId,
      padesLevel,
      timestampAt,
      signedRevisionHash: stored.fileHash,
    };
  }

  private async latestRevision(
    tx: Prisma.TransactionClient,
    request: PadesSignRequest,
  ): Promise<{ pdf: Buffer; revision: number; code: string }> {
    const document = await this.loadDocument(tx, request.target);
    const latest = await tx.signedPdfRevision.findFirst({
      where: { documentKey: documentKey(request.target) },
      orderBy: { revision: 'desc' },
      select: { revision: true, filePublicId: true, fileHash: true },
    });
    if (latest) {
      const pdf = await this.cloudinaryService.downloadFinalArtifact(latest.filePublicId);
      this.assertHash(pdf, latest.fileHash, 'SIGNED_PDF_REVISION_HASH_MISMATCH');
      return { pdf, revision: latest.revision, code: document.code };
    }

    if (!document.sourceFilePublicId) {
      throw new ConflictException({
        message: 'The source document has no managed storage reference.',
        code: 'SOURCE_DOCUMENT_STORAGE_REFERENCE_MISSING',
      });
    }
    const sourceBytes = await this.cloudinaryService.downloadDocument(document.sourceFilePublicId);
    this.assertHash(sourceBytes, document.sourceFileHash, 'SOURCE_DOCUMENT_HASH_MISMATCH');
    const signers = await tx.contractSigner.findMany({
      where: { contractId: request.target.contractId, appendixId: request.target.appendixId },
      orderBy: [{ createdAt: 'asc' }, { id: 'asc' }],
      select: { id: true, fullName: true, email: true, signerRole: true, userId: true },
    });
    const pdf = await this.finalPdfService.createPadesBase({
      documentType: request.target.appendixId ? 'APPENDIX' : 'CONTRACT',
      documentId: request.target.appendixId ?? request.target.contractId,
      documentCode: document.code,
      documentTitle: document.title,
      sourceFileHash: document.sourceFileHash,
      sourceBytes,
      generatedAt: new Date(),
      signers: signers.map((signer) => ({
        signerId: signer.id,
        fullName: signer.fullName,
        email: signer.email,
        signerRole: signer.signerRole,
        authorizationMethod: signer.userId ? 'ACCOUNT_SESSION' : 'GUEST_OTP',
      })),
    });
    await this.storeRevision(tx, request, pdf, 0, document.code, null);
    return { pdf, revision: 0, code: document.code };
  }

  private async loadDocument(tx: Prisma.TransactionClient, target: SigningTarget) {
    if (target.appendixId) {
      const appendix = await tx.appendix.findUniqueOrThrow({
        where: { id: target.appendixId },
        select: { code: true, title: true, fileHash: true, filePublicId: true },
      });
      return {
        code: appendix.code,
        title: appendix.title,
        sourceFileHash: appendix.fileHash,
        sourceFilePublicId: appendix.filePublicId,
      };
    }
    const contract = await tx.contract.findUniqueOrThrow({
      where: { id: target.contractId },
      select: {
        code: true,
        title: true,
        signingVersion: { select: { fileHash: true, filePublicId: true } },
      },
    });
    if (!contract.signingVersion) {
      throw new ConflictException({
        message: 'The contract has no frozen signing version.',
        code: 'CONTRACT_SIGNING_VERSION_NOT_FROZEN',
      });
    }
    return {
      code: contract.code,
      title: contract.title,
      sourceFileHash: contract.signingVersion.fileHash,
      sourceFilePublicId: contract.signingVersion.filePublicId,
    };
  }

  private async storeRevision(
    tx: Prisma.TransactionClient,
    request: PadesSignRequest,
    pdf: Buffer,
    revision: number,
    code: string,
    signerId: string | null,
  ): Promise<{ fileHash: string }> {
    const fileHash = this.hashingService.hashBuffer(pdf);
    const safeCode = code.replace(/[^a-zA-Z0-9_-]+/g, '-').replace(/^-+|-+$/g, '') || 'document';
    const uploaded = await this.cloudinaryService.uploadFinalArtifact(
      pdf,
      `${safeCode}-rev${revision}-${randomUUID()}.pdf`,
    );
    request.uploads.push(uploaded.public_id);
    await tx.signedPdfRevision.create({
      data: {
        documentKey: documentKey(request.target),
        contractId: request.target.contractId,
        appendixId: request.target.appendixId,
        revision,
        signerId,
        fileUrl: uploaded.secure_url,
        filePublicId: uploaded.public_id,
        fileHash,
      },
    });
    return { fileHash };
  }

  private assertHash(buffer: Buffer, expectedHash: string, code: string): void {
    if (this.hashingService.hashBuffer(buffer) !== expectedHash) {
      throw new ConflictException({
        message: 'A stored signing resource no longer matches its recorded hash.',
        code,
      });
    }
  }
}
