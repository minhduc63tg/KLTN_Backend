import { jest } from '@jest/globals';
import { PDFDocument } from 'pdf-lib';
import type { PrismaService } from '../../database/prisma.service.js';
import type { Prisma } from '../../generated/prisma/client.js';
import {
  SignatureFormat,
  SignerStatus,
  SigningAuthorizationMethod,
} from '../../generated/prisma/enums.js';
import {
  certificateSerialHex,
  createRootCa,
  issueCertificate,
  pemToDer,
  rsaSignSha256Hash,
  type PemKeyPair,
} from '../digital-signature/pki/ca-demo.js';
import type {
  SignatureActivationData,
  SigningProvider,
  SigningSubject,
} from '../digital-signature/signing-provider.interface.js';
import { verifyPdfSignatures } from '../digital-signature/verify/pdf-signature-verifier.js';
import {
  createTimeStampRequest,
  issueTimeStampToken,
  timestampImprint,
} from '../digital-signature/tsa/rfc3161.js';
import type { TimestampService } from '../digital-signature/tsa/timestamp.service.js';
import { HashingService } from '../hashing/hashing.service.js';
import type { CloudinaryService } from '../users/cloudinary.service.js';
import { FinalArtifactsService } from './final-artifacts.service.js';
import { FinalPdfService, PADES_FORMAT_VERSION } from './final-pdf.service.js';
import { PadesSigningService } from './pades-signing.service.js';

/** Any CSC-shaped provider works: this one is not LocalKeystoreProvider on purpose. */
class InMemoryProvider implements SigningProvider {
  readonly name = 'IN_MEMORY_TEST';
  readonly root = createRootCa({ commonName: 'Flow Root (CA nội bộ)', country: 'VN' });
  private readonly credentials = new Map<string, PemKeyPair>();
  authorizations = 0;

  async listCredentials(subject: SigningSubject): Promise<string[]> {
    const id = this.idOf(subject);
    return this.credentials.has(id) ? [id] : [];
  }
  async ensureCredential(subject: SigningSubject): Promise<string> {
    const id = this.idOf(subject);
    if (!this.credentials.has(id)) {
      this.credentials.set(
        id,
        issueCertificate(
          this.root,
          { commonName: subject.fullName, email: subject.email },
          { profile: 'DOCUMENT_SIGNING', validDays: 30 },
        ),
      );
    }
    return id;
  }
  async getCredentialInfo(credentialId: string) {
    const pair = this.credentials.get(credentialId)!;
    return {
      credentialId,
      certificateChain: [pemToDer(pair.certificatePem), pemToDer(this.root.certificatePem)],
      serialNumber: certificateSerialHex(pair.certificatePem),
      subjectName: credentialId,
      validFrom: new Date(),
      validTo: new Date(),
      keyAlgorithm: 'RSA' as const,
      signAlgorithms: [],
    };
  }
  async authorize(credentialId: string, hashes: Buffer[]): Promise<SignatureActivationData> {
    this.authorizations += 1;
    return { credentialId, hashes, token: 'ok', expiresAt: new Date(Date.now() + 60_000) };
  }
  async signHash(sad: SignatureActivationData, hashes: Buffer[]): Promise<Buffer[]> {
    const pair = this.credentials.get(sad.credentialId)!;
    return hashes.map((hash) => rsaSignSha256Hash(pair.privateKeyPem, hash));
  }
  private idOf(subject: SigningSubject): string {
    return subject.kind === 'REGISTERED_USER'
      ? `user:${subject.userId}`
      : `guest:${subject.signerId}`;
  }
}

const PNG_1X1 = Buffer.from(
  'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mNkYPhfDwAChwGA60e6kgAAAABJRU5ErkJggg==',
  'base64',
);
const contractId = 'bc8d6683-3a11-43aa-9f65-60b6172defa4';
const ownerId = '3d5cf260-d910-4ef8-8aef-a86f2c2ae317';
const signers = [
  {
    id: '11111111-1111-4111-8111-111111111111',
    fullName: 'Nguyễn Văn An',
    email: 'an@example.test',
    signerRole: 'Bên A',
    userId: '22222222-2222-4222-8222-222222222222',
    user: { fullName: 'Nguyễn Văn An', email: 'an@example.test' },
  },
  {
    id: '33333333-3333-4333-8333-333333333333',
    fullName: 'Trần Thị Bình',
    email: 'binh@example.test',
    signerRole: 'Bên B',
    userId: null,
    user: null,
  },
];

async function setup() {
  const hashing = new HashingService();
  const sourcePdf = await PDFDocument.create();
  sourcePdf.addPage([595.28, 841.89]);
  const sourceBytes = Buffer.from(await sourcePdf.save());
  const sourceHash = hashing.hashBuffer(sourceBytes);

  const storage = new Map<string, Buffer>([['source', sourceBytes]]);
  let uploadCount = 0;
  const cloudinary = {
    downloadDocument: jest.fn(async (id: string) => storage.get(id)!),
    downloadFinalArtifact: jest.fn(async (id: string) => Buffer.from(storage.get(id)!)),
    uploadFinalArtifact: jest.fn(async (buffer: Buffer) => {
      const id = `revision-${uploadCount++}`;
      storage.set(id, Buffer.from(buffer));
      return { public_id: id, secure_url: `https://storage.test/${id}.pdf` };
    }),
    deleteDocument: jest.fn(),
    downloadSignatureImage: jest.fn(),
  };
  type Revision = {
    documentKey: string;
    revision: number;
    signerId: string | null;
    fileUrl: string;
    filePublicId: string;
    fileHash: string;
  };
  const revisions: Revision[] = [];
  const tx = {
    $queryRaw: jest.fn(async () => [{ '?column?': 1 }]),
    contractSigner: {
      findUniqueOrThrow: jest.fn(
        async ({ where }: { where: { id: string } }) => signers.find((s) => s.id === where.id)!,
      ),
      findMany: jest.fn(async () => signers),
    },
    contract: {
      findUniqueOrThrow: jest.fn(async () => ({
        code: 'HD-001',
        title: 'Hợp đồng dịch vụ',
        signingVersion: { fileHash: sourceHash, filePublicId: 'source' },
      })),
    },
    signedPdfRevision: {
      findFirst: jest.fn(
        async ({ where }: { where: { documentKey: string } }) =>
          revisions
            .filter((r) => r.documentKey === where.documentKey)
            .sort((a, b) => b.revision - a.revision)[0] ?? null,
      ),
      create: jest.fn(async ({ data }: { data: Revision }) => {
        revisions.push(data);
        return data;
      }),
    },
  } as unknown as Prisma.TransactionClient;

  const provider = new InMemoryProvider();
  const finalPdfService = new FinalPdfService(hashing);
  // PAdES-B-T with a TSA certificate issued by the same internal demo root (no network).
  const tsaPair = issueCertificate(
    provider.root,
    { commonName: 'Flow TSA (CA nội bộ)' },
    { profile: 'TIME_STAMPING', validDays: 30 },
  );
  const timestampService = {
    padesLevel: 'B-T',
    timestampSignature: async (signatureValue: Buffer) => ({
      ...(await issueTimeStampToken(createTimeStampRequest(timestampImprint(signatureValue)), {
        certificateChain: [
          pemToDer(tsaPair.certificatePem),
          pemToDer(provider.root.certificatePem),
        ],
        signHash: async (hash) => rsaSignSha256Hash(tsaPair.privateKeyPem, hash),
      })),
      source: 'DEMO_TSA' as const,
    }),
  } as unknown as TimestampService;
  const pades = new PadesSigningService(
    provider,
    finalPdfService,
    cloudinary as unknown as CloudinaryService,
    hashing,
    timestampService,
  );
  return {
    hashing,
    sourceHash,
    storage,
    cloudinary,
    revisions,
    tx,
    provider,
    pades,
    finalPdfService,
  };
}

describe('PAdES signing flow', () => {
  it('chains one incremental signature per signer and registers the last revision as final', async () => {
    const ctx = await setup();
    const target = { contractId, appendixId: null };
    const results = [];
    for (const signer of signers) {
      await ctx.pades.lockDocument(ctx.tx, target);
      results.push(
        await ctx.pades.sign(ctx.tx, {
          target,
          signerId: signer.id,
          signingTime: new Date(),
          signatureImage: PNG_1X1,
          authorization: {
            method: signer.userId ? 'ACCOUNT_SESSION' : 'GUEST_OTP',
            signerId: signer.id,
            userId: signer.userId ?? undefined,
            authenticatedAt: new Date(),
          },
          uploads: [],
        }),
      );
    }
    expect(ctx.revisions.map((r) => [r.revision, r.signerId])).toEqual([
      [0, null],
      [1, signers[0].id],
      [2, signers[1].id],
    ]);
    expect(ctx.provider.authorizations).toBe(2);
    expect(results.map((r) => r.padesLevel)).toEqual(['B-T', 'B-T']);
    expect(results.every((r) => r.timestampAt instanceof Date)).toBe(true);
    expect(results[1].signedRevisionHash).toBe(ctx.revisions[2].fileHash);

    const finalPdf = ctx.storage.get(ctx.revisions[2].filePublicId)!;
    const report = await verifyPdfSignatures(finalPdf, [
      pemToDer(ctx.provider.root.certificatePem),
    ]);
    expect(report.allSignaturesValid).toBe(true);
    expect(report.modifiedAfterLastSignature).toBe(false);
    expect(report.signatures.map((s) => [s.fieldName, s.subFilter, s.coversWholeDocument])).toEqual(
      [
        [`Signature_${signers[0].id}`, 'ETSI.CAdES.detached', false],
        [`Signature_${signers[1].id}`, 'ETSI.CAdES.detached', true],
      ],
    );
    expect(report.signatures[0].certificateSubject).toContain('CN=Nguyễn Văn An');
    expect(report.signatures.map((s) => s.timestampValid)).toEqual([true, true]);
    expect(report.signatures[1].timestampTime?.getTime()).toBe(results[1].timestampAt?.getTime());

    // Finalization registers the latest revision without re-rendering or re-uploading it.
    const artifactCreate = jest.fn(async ({ data }: { data: Record<string, unknown> }) => ({
      ...data,
      appendixId: null,
      createdAt: new Date(),
    }));
    const auditCreate = jest.fn();
    const evidenceFor = (signer: (typeof signers)[number], index: number) => ({
      status: SignerStatus.SIGNED,
      evidence: {
        id: `evidence-${index}`,
        signerId: signer.id,
        sourceDocumentHash: ctx.sourceHash,
        signatureImageHash: ctx.hashing.hashBuffer(PNG_1X1),
        signaturePublicId: `signature-${index}`,
        authorizationMethod: signer.userId
          ? SigningAuthorizationMethod.ACCOUNT_SESSION
          : SigningAuthorizationMethod.GUEST_OTP,
        consentedAt: new Date(),
        ipAddress: null,
        userAgent: null,
        createdAt: new Date(),
        signatureFieldName: results[index].signatureFieldName,
        certificateSerial: results[index].certificateSerial,
        padesLevel: results[index].padesLevel,
        timestampAt: null,
        signedRevisionHash: results[index].signedRevisionHash,
        signer: {
          fullName: signer.fullName,
          email: signer.email,
          signerRole: signer.signerRole,
          signedAt: new Date(),
          status: SignerStatus.SIGNED,
        },
      },
    });
    const prisma = {
      contract: {
        findFirst: jest.fn(async () => ({
          id: contractId,
          code: 'HD-001',
          title: 'Hợp đồng dịch vụ',
          createdBy: ownerId,
          signatureFormat: SignatureFormat.PADES,
          signingVersion: { fileHash: ctx.sourceHash, filePublicId: 'source' },
          finalArtifact: null,
          signers: signers.map(evidenceFor),
        })),
        updateMany: jest.fn(async () => ({ count: 1 })),
      },
      signedPdfRevision: { findMany: jest.fn(async () => ctx.revisions) },
      finalSignedArtifact: { findFirst: jest.fn() },
      $transaction: jest.fn(async (callback: (client: unknown) => Promise<unknown>) =>
        callback({
          finalSignedArtifact: { create: artifactCreate },
          auditLog: { create: auditCreate },
        }),
      ),
    } as unknown as PrismaService;
    const uploadsBefore = ctx.cloudinary.uploadFinalArtifact.mock.calls.length;
    const service = new FinalArtifactsService(
      prisma,
      ctx.cloudinary as unknown as CloudinaryService,
      ctx.hashing,
      ctx.finalPdfService,
    );
    const artifact = await service.generateForContract(contractId, ownerId);
    expect(artifact.fileHash).toBe(ctx.revisions[2].fileHash);
    expect(ctx.cloudinary.uploadFinalArtifact.mock.calls.length).toBe(uploadsBefore);
    expect(artifactCreate).toHaveBeenCalledWith(
      expect.objectContaining({
        data: expect.objectContaining({
          filePublicId: ctx.revisions[2].filePublicId,
          formatVersion: PADES_FORMAT_VERSION,
        }),
      }),
    );
    const metadata = (
      auditCreate.mock.calls[0]?.[0] as { data: { metadata: Record<string, unknown> } }
    ).data.metadata;
    expect(metadata.evidenceManifest).toMatchObject({ formatVersion: PADES_FORMAT_VERSION });

    // Verification reports tampering and appended data.
    const tampered = Buffer.from(finalPdf);
    tampered.write('595.29', tampered.indexOf('595.28', 0, 'latin1'), 'latin1');
    const tamperedReport = await verifyPdfSignatures(tampered, [
      pemToDer(ctx.provider.root.certificatePem),
    ]);
    expect(tamperedReport.signatures.map((s) => s.integrityValid)).toEqual([false, false]);
    const appended = Buffer.concat([finalPdf, Buffer.from('\n% edited\n')]);
    const appendedReport = await verifyPdfSignatures(appended, [
      pemToDer(ctx.provider.root.certificatePem),
    ]);
    expect(appendedReport.modifiedAfterLastSignature).toBe(true);
    // Untrusted root: intact but not trusted.
    const untrusted = await verifyPdfSignatures(finalPdf, [
      pemToDer(createRootCa({ commonName: 'Other' }).certificatePem),
    ]);
    expect(untrusted.signatures.map((s) => [s.integrityValid, s.chainTrusted])).toEqual([
      [true, false],
      [true, false],
    ]);
  }, 120_000);

  it('refuses a stored revision whose bytes no longer match the recorded hash', async () => {
    const ctx = await setup();
    const target = { contractId, appendixId: null };
    const request = (signer: (typeof signers)[number]) => ({
      target,
      signerId: signer.id,
      signingTime: new Date(),
      signatureImage: PNG_1X1,
      authorization: {
        method: 'GUEST_OTP' as const,
        signerId: signer.id,
        authenticatedAt: new Date(),
      },
      uploads: [] as string[],
    });
    await ctx.pades.sign(ctx.tx, request(signers[0]));
    const latest = ctx.revisions[ctx.revisions.length - 1];
    ctx.storage.get(latest.filePublicId)!.write('X', 100, 'latin1');
    await expect(ctx.pades.sign(ctx.tx, request(signers[1]))).rejects.toMatchObject({
      response: { code: 'SIGNED_PDF_REVISION_HASH_MISMATCH' },
    });
  }, 120_000);
});
