import 'dotenv/config';
import assert from 'node:assert/strict';
import { randomBytes, randomUUID } from 'node:crypto';
import { ConfigService } from '@nestjs/config';
import { validateEnvironment } from '../src/config/env.validation.js';
import { JwtService } from '@nestjs/jwt';
import { PrismaService } from '../src/database/prisma.service.js';
import { BlockchainService } from '../src/blockchain/blockchain.service.js';
import { MerkleService } from '../src/blockchain/merkle.service.js';
import { VerificationService } from '../src/blockchain/verification.service.js';
import { RequestThrottleService } from '../src/modules/auth/request-throttle.service.js';
import { OtpService } from '../src/modules/auth/otp.service.js';
import { HashingService } from '../src/modules/hashing/hashing.service.js';
import { CloudinaryService } from '../src/modules/users/cloudinary.service.js';
import { GuestDocumentsService } from '../src/modules/guest-documents/guest-documents.service.js';
import { NotificationsService } from '../src/modules/notifications/notifications.service.js';

// Real Prisma/SQL/OTP/JWT/Merkle logic, with all fixtures rolled back.
// Mail, storage bytes and on-chain responses are test doubles; no network side effects.
const fixtureUserId = randomUUID();
const config = new ConfigService(
  validateEnvironment({
    ...process.env,
    JWT_ACCESS_SECRET: randomBytes(32).toString('hex'),
    JWT_REFRESH_SECRET: randomBytes(32).toString('hex'),
  }),
);
const prisma = new PrismaService(config);
const rollback = new Error('ROLLBACK_GUEST_FINAL_DOCUMENT_CHECK');
const rejected = (status: number) => (error: any) => error.getStatus?.() === status;
try {
  try {
    await prisma.$transaction(
      async (tx) => {
        const facade = Object.assign(Object.create(tx), {
          $transaction: async (work: (client: typeof tx) => unknown) => work(tx),
        }) as PrismaService;
        const hashing = new HashingService();
        const merkle = new MerkleService();
        const bytes = Buffer.from('%PDF-1.7 final document fixture');
        let storedBytes = bytes;
        let otp = '';
        const mail = {
          sendGuestDocumentOtp: async (_email: string, code: string) => {
            otp = code;
          },
        } as unknown as OtpService;
        const storage = {
          downloadFinalArtifact: async () => storedBytes,
        } as unknown as CloudinaryService;
        let chainRoot = '';
        const chain = {
          refreshRuntimeIdentity: async () => undefined,
          getConfiguredIdentity: () => ({ chainId: null, contractAddress: null }),
          getAnchoredBatch: async () => ({
            batchId: 1n,
            merkleRoot: chainRoot,
            timestamp: 1789142400n,
            executor: '0x0000000000000000000000000000000000000001',
          }),
        } as unknown as BlockchainService;
        const verification = new VerificationService(facade, merkle, chain, hashing);
        const documents = new GuestDocumentsService(
          facade,
          config,
          new JwtService(),
          mail,
          new RequestThrottleService(facade, config),
          storage,
          hashing,
          verification,
        );
        const notifications = new NotificationsService(facade, config, documents);
        await tx.user.create({
          data: {
            id: fixtureUserId,
            email: `receipt-check-${fixtureUserId}@example.invalid`,
            fullName: 'Disposable receipt owner',
            passwordHash: 'not-a-real-credential',
          },
        });
        const contract = await tx.contract.create({
          data: {
            code: `RECEIPT-${randomUUID()}`.toUpperCase(),
            title: 'Disposable final document',
            createdBy: fixtureUserId,
          },
        });
        const version = await tx.contractVersion.create({
          data: {
            contractId: contract.id,
            versionNumber: 1,
            fileUrl: 'https://example.invalid/source.pdf',
            fileHash: hashing.hashBuffer(Buffer.from('%PDF-1.7 source')),
            createdBy: fixtureUserId,
          },
        });
        const signer = await tx.contractSigner.create({
          data: {
            contractId: contract.id,
            fullName: 'Disposable guest',
            email: `guest-${randomUUID()}@example.invalid`,
            status: 'SIGNED',
            signedAt: new Date(),
            signatureImageUrl: 'https://example.invalid/signature.png',
          },
        });
        await tx.contract.update({
          where: { id: contract.id },
          data: { signingVersionId: version.id, status: 'SIGNED' },
        });
        const completed = await tx.auditLog.create({
          data: {
            entityType: 'SIGNER',
            entityId: signer.id,
            actorType: 'GUEST_SIGNER',
            action: 'SIGNER_SIGNED',
            metadata: { contractId: contract.id, appendixId: null },
          },
        });
        await notifications.queueEvent(completed.id);
        assert.equal(await tx.guestDocumentAccess.count({ where: { signerId: signer.id } }), 0);
        const artifact = await tx.finalSignedArtifact.create({
          data: {
            contractId: contract.id,
            sourceFileHash: version.fileHash,
            evidenceHash: `0x${'b'.repeat(64)}`,
            fileHash: hashing.hashBuffer(bytes),
            fileUrl: 'https://example.invalid/final.pdf',
            filePublicId: 'fixture/final.pdf',
            generatedAt: new Date(),
          },
        });
        const event = await tx.auditLog.create({
          data: {
            entityType: 'CONTRACT',
            entityId: contract.id,
            actorType: 'SYSTEM',
            action: 'FINAL_SIGNED_ARTIFACT_CREATED',
            metadata: { artifactId: artifact.id },
          },
        });
        await notifications.queueEvent(event.id);
        await notifications.queueEvent(event.id);
        const access = await tx.guestDocumentAccess.findUniqueOrThrow({
          where: { artifactId_signerId: { artifactId: artifact.id, signerId: signer.id } },
        });
        assert.equal(
          await tx.notification.count({
            where: { contractId: contract.id, type: 'GUEST_DOCUMENT_READY' },
          }),
          1,
        );
        const job = await tx.notification.findFirstOrThrow({
          where: { contractId: contract.id, type: 'GUEST_DOCUMENT_READY' },
        });
        assert.equal(job.actionPath, `/guest-documents#delivery=${access.id}`);
        assert.equal(job.status, 'PENDING');
        assert(!job.body.includes(artifact.fileUrl));
        assert.equal(job.recipientEmail, signer.email);
        await documents.requestOtp(access.id, '127.0.0.1');
        assert.match(otp, /^\d{6}$/);
        const challenged = await tx.guestDocumentAccess.findUniqueOrThrow({
          where: { id: access.id },
        });
        assert.notEqual(challenged.otpHash, otp);
        await assert.rejects(
          documents.verifyOtp(access.id, otp === '000000' ? '111111' : '000000', '127.0.0.1'),
          rejected(401),
        );
        const session = await documents.verifyOtp(access.id, otp, '127.0.0.1');
        await assert.rejects(documents.verifyOtp(access.id, otp, '127.0.0.1'), rejected(401));
        const row = await documents.authorize(access.id, `Bearer ${session.accessToken}`);
        assert.equal(documents.metadata(row).fileHash, artifact.fileHash);
        assert(!('fileUrl' in documents.metadata(row)));
        await assert.rejects(
          documents.authorize(randomUUID(), `Bearer ${session.accessToken}`),
          rejected(401),
        );
        await assert.rejects(
          documents.verify(row),
          (error: any) => error.getResponse?.().code === 'FINAL_ARTIFACT_ANCHOR_NOT_FOUND',
        );
        assert.deepEqual(await documents.download(row), bytes);
        storedBytes = Buffer.from('%PDF-1.7 modified storage');
        await assert.rejects(documents.download(row), rejected(409));
        storedBytes = bytes;
        const tree = merkle.buildMerkleRoot([artifact.fileHash]);
        chainRoot = tree.merkleRoot;
        const batch = await tx.anchorBatch.create({
          data: {
            status: 'CONFIRMED',
            strategy: 'INDIVIDUAL',
            merkleRoot: tree.merkleRoot,
            txHash: `0x${randomBytes(32).toString('hex')}`,
            itemCount: 1,
          },
        });
        await tx.anchorItem.create({
          data: {
            batchId: batch.id,
            finalArtifactId: artifact.id,
            leafHash: tree.items[0].leafHash,
            merkleProof: tree.items[0].merkleProof,
            position: 0,
          },
        });
        assert.equal((await documents.verify(row, bytes)).verified, true);
        assert.equal((await documents.verify(row, Buffer.from('%PDF-1.7 source'))).verified, false);
        assert.equal((await documents.queueByOwner(artifact.id, fixtureUserId)).queuedCount, 0);
        await assert.rejects(documents.queueByOwner(artifact.id, randomUUID()), rejected(404));
        await tx.guestDocumentAccess.update({
          where: { id: access.id },
          data: {
            lastEmailQueuedAt: new Date(Date.now() - 16 * 60_000),
            otpLastSentAt: new Date(Date.now() - 61_000),
          },
        });
        assert.equal((await documents.queueByOwner(artifact.id, fixtureUserId)).queuedCount, 1);
        await documents.requestOtp(access.id, '127.0.0.1');
        await assert.rejects(
          documents.authorize(access.id, `Bearer ${session.accessToken}`),
          rejected(401),
        );
        assert.equal(
          await tx.notification.count({
            where: { contractId: contract.id, type: 'GUEST_DOCUMENT_READY' },
          }),
          2,
        );
        throw rollback;
      },
      { maxWait: 15_000, timeout: 90_000 },
    );
  } catch (error) {
    if (error !== rollback) throw error;
  }
  assert.equal(await prisma.user.count({ where: { id: fixtureUserId } }), 0);
  console.log(
    'PASS: real DB event/outbox dedupe, exact guest scope, OTP/JWT consumption/expiry version, canonical PDF hash, final-PDF Merkle verification and owner resend. All fixtures rolled back. No real emails, uploads, downloads or chain calls.',
  );
} finally {
  await prisma.$disconnect();
}
