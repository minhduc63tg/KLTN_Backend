import { ConfigService } from '@nestjs/config';
import { JwtService } from '@nestjs/jwt';
import { jest } from '@jest/globals';
import { createHmac } from 'node:crypto';
import { PrismaService } from '../../database/prisma.service.js';
import { VerificationService } from '../../blockchain/verification.service.js';
import { OtpService } from '../auth/otp.service.js';
import { RequestThrottleService } from '../auth/request-throttle.service.js';
import { CloudinaryService } from '../users/cloudinary.service.js';
import { HashingService } from '../hashing/hashing.service.js';
import {
  GuestDocumentsService,
  GUEST_DOCUMENT_AUDIENCE,
  GUEST_DOCUMENT_ISSUER,
} from './guest-documents.service.js';

const id = 'c5ba98bd-0ab4-4658-af11-83dad186251b';
const artifactId = '723c9c97-c97d-4b8f-8a38-9d9365b21bc7';
const signerId = '99531505-b049-4b54-b4b8-92e51f8d19a3';
const owner = 'owner-id';
const master = 'guest-document-test-only-master-key';
const mock = () => jest.fn<(...args: any[]) => Promise<any>>();
export function receiptFixture() {
  const bytes = Buffer.from('%PDF-1.7 canonical final PDF');
  const hashing = new HashingService();
  const signer: any = {
    id: signerId,
    email: 'guest@example.com',
    fullName: 'Guest',
    userId: null,
    status: 'SIGNED',
    contractId: 'contract-id',
    appendixId: null,
  };
  const document: any = {
    id: 'contract-id',
    code: 'CTR-001',
    title: 'Contract',
    createdBy: owner,
    signers: [
      signer,
      { ...signer, id: 'account-signer', userId: 'account-user', email: 'account@example.com' },
    ],
    status: 'SIGNED',
  };
  const artifact: any = {
    id: artifactId,
    contractId: document.id,
    appendixId: null,
    contract: document,
    appendix: null,
    generatedAt: new Date(),
    filePublicId: 'fixture/final.pdf',
    fileUrl: 'https://example.invalid/private.pdf',
    fileHash: hashing.hashBuffer(bytes),
  };
  let row: any = {
    id,
    artifactId,
    signerId,
    recipientEmail: signer.email,
    accessVersion: 1,
    otpHash: null,
    otpExpiresAt: null,
    otpLastSentAt: null,
    otpAttemptCount: 0,
    lastEmailQueuedAt: null,
    artifact,
    signer,
  };
  const db = {
    $queryRaw: mock().mockResolvedValue([]),
    finalSignedArtifact: { findUnique: mock().mockResolvedValue(artifact) },
    guestDocumentAccess: {
      findUnique: mock().mockImplementation(async () => (row ? { ...row } : null)),
      upsert: mock().mockImplementation(async () => ({ ...row })),
      updateMany: mock().mockImplementation(async ({ where, data }: any) => {
        if (
          !row ||
          ('accessVersion' in where && where.accessVersion !== row.accessVersion) ||
          ('otpHash' in where && where.otpHash !== row.otpHash) ||
          (where.otpAttemptCount && row.otpAttemptCount >= where.otpAttemptCount.lt) ||
          (where.otpExpiresAt &&
            (!row.otpExpiresAt || row.otpExpiresAt <= where.otpExpiresAt.gt)) ||
          ('lastEmailQueuedAt' in where && where.lastEmailQueuedAt !== row.lastEmailQueuedAt) ||
          (where.OR &&
            row.lastEmailQueuedAt &&
            row.lastEmailQueuedAt > where.OR[1].lastEmailQueuedAt.lte)
        )
          return { count: 0 };
        const next = { ...row };
        for (const [key, value] of Object.entries(data))
          next[key] =
            value && typeof value === 'object' && 'increment' in value
              ? row[key] + Number(value.increment)
              : value;
        row = next;
        return { count: 1 };
      }),
    },
    notification: { createMany: mock().mockResolvedValue({ count: 1 }) },
    auditLog: { create: mock().mockResolvedValue({}) },
  };
  const prisma: any = {
    ...db,
    $transaction: mock().mockImplementation(async (callback: (tx: typeof db) => unknown) =>
      callback(db),
    ),
  };
  const config = {
    getOrThrow: () => master,
    get: (_key: string, fallback: unknown) => fallback,
  } as unknown as ConfigService;
  const mail = { sendGuestDocumentOtp: mock().mockResolvedValue(undefined) };
  const throttle = { allow: mock().mockResolvedValue(true) };
  const storage = { downloadFinalArtifact: mock().mockResolvedValue(bytes) };
  const verification = {
    verifyAnchorIntegrity: mock().mockResolvedValue({
      verified: true,
      checks: {
        uploadedFileMatchesStoredHash: null,
        fileHashMatchesAnchor: true,
        merkleProofValid: true,
        transactionConfirmed: true,
        onChainRootMatches: true,
      },
    }),
  };
  const jwt = new JwtService();
  const service = new GuestDocumentsService(
    prisma as PrismaService,
    config,
    jwt,
    mail as unknown as OtpService,
    throttle as unknown as RequestThrottleService,
    storage as unknown as CloudinaryService,
    hashing,
    verification as unknown as VerificationService,
  );
  const authenticate = async () => {
    await service.requestOtp(id, '127.0.0.1');
    const otp = mail.sendGuestDocumentOtp.mock.calls.at(-1)![1];
    return service.verifyOtp(id, otp, '127.0.0.1');
  };
  return {
    service,
    prisma,
    db,
    signer,
    artifact,
    document,
    jwt,
    storage,
    mail,
    throttle,
    verification,
    bytes,
    row: () => row,
    setRow: (value: any) => {
      row = value;
    },
    authenticate,
  };
}

describe('Guest final PDF delivery and exact access scope', () => {
  it('queues once for signed guests only, with a private pickup reference, not a storage URL or public QR', async () => {
    const f = receiptFixture();
    expect(await f.service.queueForArtifact(f.db as never, artifactId)).toMatchObject({
      queuedCount: 1,
      guestCount: 1,
    });
    expect(await f.service.queueForArtifact(f.db as never, artifactId)).toMatchObject({
      queuedCount: 0,
    });
    const job = f.db.notification.createMany.mock.calls[0][0].data[0];
    expect(job).toMatchObject({
      type: 'GUEST_DOCUMENT_READY',
      recipientEmail: f.signer.email,
      signerId,
      contractId: 'contract-id',
      appendixId: null,
      actionPath: `/guest-documents#delivery=${id}`,
    });
    expect(job.body).toContain('không đồng nghĩa');
    expect(JSON.stringify(job)).not.toContain(f.artifact.fileUrl);
    expect(f.db.notification.createMany).toHaveBeenCalledTimes(1);
  });
  it('uses appendix recipients, never the parent contract signer list', async () => {
    const f = receiptFixture();
    f.artifact.appendixId = 'appendix-id';
    f.artifact.contractId = null;
    f.artifact.contract = null;
    f.artifact.appendix = {
      ...f.document,
      id: 'appendix-id',
      contractId: 'parent-contract',
      contract: { createdBy: owner },
    };
    await f.service.queueForArtifact(f.db as never, artifactId);
    expect(f.db.notification.createMany.mock.calls[0][0].data[0]).toMatchObject({
      contractId: 'parent-contract',
      appendixId: 'appendix-id',
    });
  });
  it('never queues a final-ready email if the artifact or complete signer set is missing', async () => {
    const f = receiptFixture();
    f.db.finalSignedArtifact.findUnique.mockResolvedValueOnce(null);
    await expect(f.service.queueForArtifact(f.db as never, artifactId)).rejects.toMatchObject({
      status: 404,
    });
    f.signer.status = 'PENDING';
    await expect(f.service.queueForArtifact(f.db as never, artifactId)).rejects.toMatchObject({
      status: 409,
    });
    expect(f.db.notification.createMany).not.toHaveBeenCalled();
  });
  it('restricts manual sends to the owner and enforces the 15-minute cooldown', async () => {
    const f = receiptFixture();
    await expect(f.service.queueByOwner(artifactId, 'other')).rejects.toMatchObject({
      status: 404,
    });
    expect((await f.service.queueByOwner(artifactId, owner)).queuedCount).toBe(1);
    expect((await f.service.queueByOwner(artifactId, owner)).queuedCount).toBe(0);
    f.row().lastEmailQueuedAt = new Date(Date.now() - 16 * 60_000);
    expect((await f.service.queueByOwner(artifactId, owner)).queuedCount).toBe(1);
    expect(f.db.auditLog.create).toHaveBeenCalledTimes(2);
  });
  it('does not expose metadata or send email for an unknown or mismatched pickup reference', async () => {
    const f = receiptFixture();
    f.setRow(null);
    expect(await f.service.requestOtp(id, '127.0.0.1')).toHaveProperty('expiresAt');
    expect(f.mail.sendGuestDocumentOtp).not.toHaveBeenCalled();
    await expect(f.service.authorize(id)).rejects.toMatchObject({ status: 401 });
  });
  it('emails only the bound signer, stores no plaintext OTP and issues a ten-minute read-only session', async () => {
    const f = receiptFixture();
    const session = await f.authenticate();
    const otp = f.mail.sendGuestDocumentOtp.mock.calls[0][1];
    expect(otp).toMatch(/^\d{6}$/);
    expect(f.mail.sendGuestDocumentOtp.mock.calls[0][0]).toBe(f.signer.email);
    expect(f.row().otpHash).toBeNull();
    expect(JSON.stringify(f.db.guestDocumentAccess.updateMany.mock.calls)).not.toContain(
      `"${otp}"`,
    );
    const payload = f.jwt.decode(session.accessToken);
    expect(payload).toMatchObject({
      sub: id,
      artifactId,
      scope: 'final-document:read',
      tokenType: 'guest-document',
    });
    expect(payload.exp - payload.iat).toBe(600);
    const authorized = await f.service.authorize(id, `Bearer ${session.accessToken}`);
    expect(f.service.metadata(authorized)).not.toHaveProperty('fileUrl');
    expect(f.service.metadata(authorized)).not.toHaveProperty('recipientEmail');
    await expect(f.service.verifyOtp(id, otp, '127.0.0.1')).rejects.toMatchObject({ status: 401 });
  });
  it('rejects wrong, expired and already consumed OTPs without exceeding five attempts', async () => {
    const f = receiptFixture();
    await f.service.requestOtp(id, '127.0.0.1');
    const otp = f.mail.sendGuestDocumentOtp.mock.calls[0][1];
    const wrong = otp === '000000' ? '111111' : '000000';
    for (let n = 0; n < 7; n++)
      await expect(f.service.verifyOtp(id, wrong, '127.0.0.1')).rejects.toMatchObject({
        status: 401,
      });
    expect(f.row().otpAttemptCount).toBe(5);
    await expect(f.service.verifyOtp(id, otp, '127.0.0.1')).rejects.toMatchObject({ status: 401 });
    f.row().otpAttemptCount = 0;
    f.row().otpExpiresAt = new Date(0);
    await expect(f.service.verifyOtp(id, otp, '127.0.0.1')).rejects.toMatchObject({ status: 401 });
  });
  it('prevents OTP races and revokes old sessions after a fresh challenge', async () => {
    const f = receiptFixture();
    const session = await f.authenticate();
    await expect(f.service.requestOtp(id, '127.0.0.1')).rejects.toMatchObject({ status: 429 });
    f.row().otpLastSentAt = new Date(Date.now() - 61_000);
    await f.service.requestOtp(id, '127.0.0.1');
    await expect(f.service.authorize(id, `Bearer ${session.accessToken}`)).rejects.toMatchObject({
      status: 401,
    });
    const otp = f.mail.sendGuestDocumentOtp.mock.calls.at(-1)![1];
    f.db.guestDocumentAccess.updateMany.mockResolvedValueOnce({ count: 0 });
    await expect(f.service.verifyOtp(id, otp, '127.0.0.1')).rejects.toMatchObject({ status: 401 });
  });
  it('fails closed on email failure and applies persistent IP/email limits', async () => {
    const f = receiptFixture();
    f.mail.sendGuestDocumentOtp.mockRejectedValueOnce(new Error('private provider error'));
    await expect(f.service.requestOtp(id, '127.0.0.1')).rejects.toMatchObject({
      status: 503,
      response: { code: 'GUEST_DOCUMENT_EMAIL_UNAVAILABLE' },
    });
    expect(f.row().otpHash).toBeNull();
    f.throttle.allow.mockResolvedValue(false);
    await expect(f.service.requestOtp(id, '127.0.0.1')).rejects.toMatchObject({ status: 429 });
    await expect(f.service.verifyOtp(id, '123456', '127.0.0.1')).rejects.toMatchObject({
      status: 429,
    });
  });
  it('rejects other-document tokens, revoked versions, modified scopes, expired JWTs and normal account credentials', async () => {
    const f = receiptFixture();
    const session = await f.authenticate();
    await expect(
      f.service.authorize('different-receipt', `Bearer ${session.accessToken}`),
    ).rejects.toMatchObject({ status: 401 });
    f.signer.appendixId = 'other-appendix';
    await expect(f.service.authorize(id, `Bearer ${session.accessToken}`)).rejects.toMatchObject({
      status: 401,
    });
    f.signer.appendixId = null;
    const secret = createHmac('sha256', master).update('guest-final-document:v1').digest('hex');
    for (const payload of [
      {
        sub: id,
        artifactId,
        version: f.row().accessVersion,
        tokenType: 'guest-signing',
        scope: 'document:sign',
      },
      {
        sub: id,
        artifactId: 'different',
        version: f.row().accessVersion,
        tokenType: 'guest-document',
        scope: 'final-document:read',
      },
    ]) {
      const token = await f.jwt.signAsync(payload, {
        secret,
        issuer: GUEST_DOCUMENT_ISSUER,
        audience: GUEST_DOCUMENT_AUDIENCE,
        expiresIn: 600,
      });
      await expect(f.service.authorize(id, `Bearer ${token}`)).rejects.toMatchObject({
        status: 401,
      });
    }
    const expired = await f.jwt.signAsync(
      {
        sub: id,
        artifactId,
        version: f.row().accessVersion,
        tokenType: 'guest-document',
        scope: 'final-document:read',
      },
      { secret, issuer: GUEST_DOCUMENT_ISSUER, audience: GUEST_DOCUMENT_AUDIENCE, expiresIn: -1 },
    );
    const account = await f.jwt.signAsync({ sub: id }, { secret: master });
    await expect(f.service.authorize(id, `Bearer ${account}`)).rejects.toMatchObject({
      status: 401,
    });
    await expect(f.service.authorize(id, `Bearer ${expired}`)).rejects.toMatchObject({
      status: 401,
    });
  });
  it('downloads only canonical bytes and refuses tampered storage, independently of anchor availability', async () => {
    const f = receiptFixture();
    const session = await f.authenticate();
    const row = await f.service.authorize(id, `Bearer ${session.accessToken}`);
    await expect(f.service.download(row)).resolves.toEqual(f.bytes);
    expect(f.verification.verifyAnchorIntegrity).not.toHaveBeenCalled();
    f.storage.downloadFinalArtifact.mockResolvedValueOnce(Buffer.from('%PDF-1.7 changed'));
    await expect(f.service.download(row)).rejects.toMatchObject({
      status: 409,
      response: { code: 'FINAL_DOCUMENT_HASH_MISMATCH' },
    });
    f.storage.downloadFinalArtifact.mockRejectedValueOnce(new Error('secret Cloudinary URL'));
    await expect(f.service.download(row)).rejects.toMatchObject({ status: 503 });
  });
  it('reuses canonical final-artifact verification, and never falls back to the source document', async () => {
    const f = receiptFixture();
    const session = await f.authenticate();
    const row = await f.service.authorize(id, `Bearer ${session.accessToken}`);
    await f.service.verify(row, f.bytes);
    expect(f.verification.verifyAnchorIntegrity).toHaveBeenCalledWith(
      { finalArtifactId: artifactId },
      f.artifact.fileHash,
      f.artifact.fileHash,
      expect.any(String),
      'FINAL_ARTIFACT_ANCHOR_NOT_FOUND',
    );
    await expect(f.service.verify(row, Buffer.from('not a PDF'))).rejects.toMatchObject({
      status: 415,
    });
  });
});
