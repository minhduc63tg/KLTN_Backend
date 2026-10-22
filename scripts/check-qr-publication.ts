import 'dotenv/config';
import assert from 'node:assert/strict';
import { createHash, randomBytes, randomUUID } from 'node:crypto';
import { ConfigService } from '@nestjs/config';
import { PrismaService } from '../src/database/prisma.service.js';
import { VerificationService } from '../src/blockchain/verification.service.js';
import { HashingService } from '../src/modules/hashing/hashing.service.js';
import { QrTarget } from '../src/modules/qr/dto/qr-publication.dto.js';
import { QrService } from '../src/modules/qr/qr.service.js';

// Disposable fixtures in one rolled-back transaction. No uploads, emails,
// real chain calls, existing publication changes, or public-code logging.
const config = new ConfigService({ DATABASE_URL: process.env.DATABASE_URL });
const prisma = new PrismaService(config);
const fixtureUserId = randomUUID();
const rollback = new Error('ROLLBACK_QR_SMOKE_TEST');
try {
  try {
    await prisma.$transaction(
      async (tx) => {
        await tx.user.create({
          data: {
            id: fixtureUserId,
            email: `qr-smoke-${fixtureUserId}@example.invalid`,
            fullName: 'Disposable QR check',
            passwordHash: 'not-a-login-hash',
          },
        });
        const contract = await tx.contract.create({
          data: {
            code: `QR-CHECK-${randomUUID()}`.toUpperCase(),
            title: 'Disposable QR contract',
            createdBy: fixtureUserId,
          },
        });
        const version = await tx.contractVersion.create({
          data: {
            contractId: contract.id,
            versionNumber: 1,
            fileUrl: 'https://example.invalid/source.pdf',
            fileHash: `0x${'a'.repeat(64)}`,
            createdBy: fixtureUserId,
          },
        });
        await tx.contract.update({
          where: { id: contract.id },
          data: { signingVersionId: version.id, status: 'SIGNED' },
        });
        const appendix = await tx.appendix.create({
          data: {
            contractId: contract.id,
            code: 'QR-APPENDIX',
            title: 'Disposable QR appendix',
            status: 'SIGNED',
            fileUrl: 'https://example.invalid/appendix.pdf',
            fileHash: `0x${'b'.repeat(64)}`,
            createdBy: fixtureUserId,
          },
        });
        const batch = await tx.anchorBatch.create({
          data: { strategy: 'INDIVIDUAL', status: 'CONFIRMED', itemCount: 2 },
        });
        await tx.anchorItem.createMany({
          data: [
            {
              batchId: batch.id,
              contractVersionId: version.id,
              leafHash: version.fileHash,
              merkleProof: [],
              position: 0,
            },
            {
              batchId: batch.id,
              appendixId: appendix.id,
              leafHash: appendix.fileHash,
              merkleProof: [],
              position: 1,
            },
          ],
        });
        const verification = {
          verifyAnchorIntegrity: async () => ({ verified: true, checks: {} }),
        } as unknown as VerificationService;
        // Keep the real Prisma transaction/row locks, but avoid nesting transactions.
        const facade = Object.assign(Object.create(tx), {
          $transaction: async (callback: (client: typeof tx) => unknown) => callback(tx),
        }) as PrismaService;
        const service = new QrService(facade, verification, new HashingService(), config);
        const empty = await service.getPublication(
          QrTarget.CONTRACT_VERSION,
          version.id,
          fixtureUserId,
        );
        assert.equal(empty.status, 'NOT_ISSUED');
        const first = await service.issueContractVersionCode(version.id, fixtureUserId);
        assert.deepEqual(await service.issueContractVersionCode(version.id, fixtureUserId), first);
        assert.equal(
          (await service.getPublication(QrTarget.CONTRACT_VERSION, version.id, fixtureUserId))
            .verificationCode,
          first.verificationCode,
        );
        const rotated = await service.rotateCode(
          QrTarget.CONTRACT_VERSION,
          version.id,
          fixtureUserId,
          first.revision,
        );
        assert.notEqual(rotated.verificationCode, first.verificationCode);
        await assert.rejects(
          service.verifyCode(first.verificationCode),
          (error: any) => error.getStatus() === 404,
        );
        assert.equal((await service.verifyCode(rotated.verificationCode!)).verified, true);
        await assert.rejects(
          service.revokeCode(QrTarget.CONTRACT_VERSION, version.id, fixtureUserId, first.revision),
          (error: any) => error.getStatus() === 409,
        );
        const revoked = await service.revokeCode(
          QrTarget.CONTRACT_VERSION,
          version.id,
          fixtureUserId,
          rotated.revision!,
        );
        assert.equal(revoked.status, 'REVOKED');
        assert.equal(revoked.verificationCode, null);
        await assert.rejects(
          service.verifyCode(rotated.verificationCode!),
          (error: any) => error.getStatus() === 404,
        );
        await assert.rejects(
          service.issueContractVersionCode(version.id, fixtureUserId),
          (error: any) => error.getStatus() === 409,
        );
        const republished = await service.rotateCode(
          QrTarget.CONTRACT_VERSION,
          version.id,
          fixtureUserId,
          revoked.revision!,
        );
        assert.notEqual(republished.verificationCode, rotated.verificationCode);
        await assert.rejects(
          service.getPublication(QrTarget.CONTRACT_VERSION, version.id, randomUUID()),
          (error: any) => error.getStatus() === 404,
        );

        const legacyCode = randomBytes(32).toString('base64url');
        const codeHash = createHash('sha256').update(legacyCode).digest('hex');
        await tx.publicVerification.create({
          data: { appendixId: appendix.id, codeHash, createdBy: fixtureUserId },
        });
        const upgraded = await service.issueAppendixCode(appendix.id, fixtureUserId);
        assert.equal((await service.verifyCode(legacyCode)).verified, true);
        assert.equal((await service.verifyCode(upgraded.verificationCode)).verified, true);
        const legacyRevoked = await service.revokeCode(
          QrTarget.APPENDIX,
          appendix.id,
          fixtureUserId,
          upgraded.revision,
        );
        assert.equal(legacyRevoked.legacyLinkActive, false);
        for (const code of [legacyCode, upgraded.verificationCode])
          await assert.rejects(service.verifyCode(code), (error: any) => error.getStatus() === 404);
        assert.equal(await tx.contractVersion.count({ where: { id: version.id } }), 1);
        assert.equal(await tx.anchorItem.count({ where: { batchId: batch.id } }), 2);
        assert.equal(await tx.auditLog.count({ where: { actorId: fixtureUserId } }), 6);
        throw rollback;
      },
      { maxWait: 15_000, timeout: 90_000 },
    );
  } catch (error) {
    if (error !== rollback) throw error;
  }
  assert.equal(await prisma.user.count({ where: { id: fixtureUserId } }), 0);
  console.log(
    'PASS: real Prisma QR issue/read/retry, legacy aliases, rotate/revoke/republication, ownership, revision guards and audit writes. All fixtures rolled back; no emails/uploads/chain calls.',
  );
} finally {
  await prisma.$disconnect();
}
