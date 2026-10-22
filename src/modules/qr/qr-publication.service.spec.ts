import { createHash } from 'node:crypto';
import { ConfigService } from '@nestjs/config';
import { jest } from '@jest/globals';
import { VerificationService } from '../../blockchain/verification.service.js';
import { PrismaService } from '../../database/prisma.service.js';
import { HashingService } from '../hashing/hashing.service.js';
import { QrTarget } from './dto/qr-publication.dto.js';
import { QrService } from './qr.service.js';

const owner = '99531505-b049-4b54-b4b8-92e51f8d19a3';
const id = '723c9c97-c97d-4b8f-8a38-9d9365b21bc7';
const hash = (code: string) => createHash('sha256').update(code).digest('hex');

function fixture() {
  let row: any = null;
  let anchored = true;
  const owned = jest.fn(async ({ where }: any) =>
    where.id === id && JSON.stringify(where).includes(owner) && (!where.anchorItems || anchored)
      ? { id }
      : null,
  );
  const create = jest.fn(
    async ({ data }: any) =>
      (row = { id: 'publication-id', revision: 1, revokedAt: null, ...data }),
  );
  const update = jest.fn(
    async ({ data }: any) => (row = { ...row, ...data, revision: row.revision + 1 }),
  );
  const findUnique = jest.fn(async () => row);
  const findFirst = jest.fn(async ({ where }: any) => {
    if (
      !row ||
      row.revokedAt ||
      !where.OR.some(
        (candidate: any) =>
          candidate.publicCode === row.publicCode || candidate.codeHash === row.codeHash,
      )
    )
      return null;
    return {
      contractVersion: {
        id,
        fileHash: `0x${'a'.repeat(64)}`,
        versionNumber: 1,
        contract: { code: 'CTR-001', title: 'Contract' },
      },
      appendix: null,
      finalArtifact: null,
    };
  });
  const audit = jest.fn(async (_args: any) => ({}));
  const queryRaw = jest.fn(async () => []);
  const db = {
    contractVersion: { findFirst: owned },
    appendix: { findFirst: owned },
    finalSignedArtifact: { findFirst: owned },
    publicVerification: { findUnique, findFirst, create, update },
    auditLog: { create: audit },
    $queryRaw: queryRaw,
  };
  let queue: Promise<unknown> = Promise.resolve();
  const transaction = jest.fn((callback: (tx: typeof db) => Promise<unknown>) => {
    const run = queue.then(async () => {
      const previous = row ? { ...row } : null;
      try {
        return await callback(db);
      } catch (error) {
        row = previous;
        throw error;
      }
    });
    queue = run.catch(() => undefined);
    return run;
  });
  const verify = jest.fn(async () => ({
    verified: true,
    checks: {
      uploadedFileMatchesStoredHash: null,
      fileHashMatchesAnchor: true,
      merkleProofValid: true,
      transactionConfirmed: true,
      onChainRootMatches: true,
    },
  }));
  const service = new QrService(
    { ...db, $transaction: transaction } as unknown as PrismaService,
    { verifyAnchorIntegrity: verify } as unknown as VerificationService,
    new HashingService(),
    { get: (_key: string, fallback: string) => fallback } as unknown as ConfigService,
  );
  return {
    service,
    create,
    update,
    audit,
    owned,
    queryRaw,
    verify,
    row: () => row,
    setAnchored: (value: boolean) => {
      anchored = value;
    },
    legacy: (code: string) => {
      row = {
        id: 'publication-id',
        codeHash: hash(code),
        publicCode: null,
        issuedAt: new Date('2026-09-12T04:00:00Z'),
        revokedAt: null,
        revision: 1,
        contractVersionId: id,
        createdBy: owner,
      };
    },
  };
}

describe('Stable public QR lifecycle', () => {
  it.each(Object.values(QrTarget))(
    'keeps the %s code stable across reads and repeated creation requests',
    async (target) => {
      const f = fixture();
      const issue =
        target === QrTarget.CONTRACT_VERSION
          ? () => f.service.issueContractVersionCode(id, owner)
          : target === QrTarget.APPENDIX
            ? () => f.service.issueAppendixCode(id, owner)
            : () => f.service.issueFinalArtifactCode(id, owner);
      const first = await issue();
      const again = await issue();
      const current = await f.service.getPublication(target, id, owner);
      expect(first).toEqual(again);
      expect(current).toMatchObject({
        status: 'ACTIVE',
        verificationCode: first.verificationCode,
        revision: 1,
        legacyLinkActive: false,
      });
      expect(first.verificationCode).toMatch(/^[A-Za-z0-9_-]{43}$/);
      expect(f.row().codeHash).toBe(hash(first.verificationCode));
      expect(f.create).toHaveBeenCalledTimes(1);
      expect(f.update).not.toHaveBeenCalled();
      expect(f.audit).toHaveBeenCalledTimes(1);
      expect(JSON.stringify(f.audit.mock.calls)).not.toContain(first.verificationCode);
    },
  );

  it('does not create, rotate or upgrade during GET', async () => {
    const f = fixture();
    await expect(
      f.service.getPublication(QrTarget.CONTRACT_VERSION, id, owner),
    ).resolves.toMatchObject({ status: 'NOT_ISSUED', verificationCode: null, revision: null });
    f.legacy('A'.repeat(43));
    await expect(
      f.service.getPublication(QrTarget.CONTRACT_VERSION, id, owner),
    ).resolves.toMatchObject({
      status: 'ACTIVE',
      verificationCode: null,
      legacyLinkActive: true,
      revision: 1,
    });
    expect(f.update).not.toHaveBeenCalled();
    expect(f.create).not.toHaveBeenCalled();
    expect(f.audit).not.toHaveBeenCalled();
  });

  it('preserves the old hash-only link while adding a recoverable stable QR', async () => {
    const f = fixture();
    const legacy = 'A'.repeat(43);
    f.legacy(legacy);
    const result = await f.service.issueContractVersionCode(id, owner);
    expect(result.verificationCode).not.toBe(legacy);
    expect(f.row().codeHash).toBe(hash(legacy));
    await expect(f.service.verifyCode(legacy)).resolves.toMatchObject({ verified: true });
    await expect(f.service.verifyCode(result.verificationCode)).resolves.toMatchObject({
      verified: true,
    });
    expect(
      (await f.service.getPublication(QrTarget.CONTRACT_VERSION, id, owner)).legacyLinkActive,
    ).toBe(true);
  });

  it('rotation invalidates both the canonical and pre-upgrade links', async () => {
    const f = fixture();
    const legacy = 'A'.repeat(43);
    f.legacy(legacy);
    const old = await f.service.issueContractVersionCode(id, owner);
    const next = await f.service.rotateCode(QrTarget.CONTRACT_VERSION, id, owner, old.revision);
    expect(next.verificationCode).not.toBe(old.verificationCode);
    expect(next.legacyLinkActive).toBe(false);
    for (const code of [legacy, old.verificationCode])
      await expect(f.service.verifyCode(code)).rejects.toMatchObject({
        response: { code: 'PUBLIC_VERIFICATION_NOT_FOUND' },
      });
    await expect(f.service.verifyCode(next.verificationCode!)).resolves.toMatchObject({
      verified: true,
    });
  });

  it('revocation blocks stored and uploaded-file verification, without deleting records', async () => {
    const f = fixture();
    const legacy = 'A'.repeat(43);
    f.legacy(legacy);
    const old = await f.service.issueContractVersionCode(id, owner);
    const revoked = await f.service.revokeCode(QrTarget.CONTRACT_VERSION, id, owner, old.revision);
    expect(revoked).toMatchObject({
      status: 'REVOKED',
      verificationCode: null,
      verificationPath: null,
      legacyLinkActive: false,
    });
    expect(revoked.revokedAt).not.toBeNull();
    for (const code of [legacy, old.verificationCode]) {
      await expect(f.service.verifyCode(code)).rejects.toMatchObject({
        response: { code: 'PUBLIC_VERIFICATION_NOT_FOUND' },
      });
      await expect(
        f.service.verifyCodeFile(code, Buffer.from('%PDF-1.7 test')),
      ).rejects.toMatchObject({ response: { code: 'PUBLIC_VERIFICATION_NOT_FOUND' } });
    }
    expect(f.verify).not.toHaveBeenCalled();
    expect(f.row()).not.toBeNull();
    expect(f.audit).toHaveBeenLastCalledWith(
      expect.objectContaining({ data: expect.objectContaining({ action: 'QR_REVOKED' }) }),
    );
  });

  it('cannot silently restore revoked codes; explicit republication creates a different code', async () => {
    const f = fixture();
    const first = await f.service.issueContractVersionCode(id, owner);
    const revoked = await f.service.revokeCode(
      QrTarget.CONTRACT_VERSION,
      id,
      owner,
      first.revision,
    );
    await expect(f.service.issueContractVersionCode(id, owner)).rejects.toMatchObject({
      response: { code: 'PUBLICATION_REVOKED' },
    });
    const published = await f.service.rotateCode(
      QrTarget.CONTRACT_VERSION,
      id,
      owner,
      revoked.revision!,
    );
    expect(published.status).toBe('ACTIVE');
    expect(published.verificationCode).not.toBe(first.verificationCode);
    await expect(f.service.verifyCode(first.verificationCode)).rejects.toMatchObject({
      response: { code: 'PUBLIC_VERIFICATION_NOT_FOUND' },
    });
  });

  it.each(['rotate', 'revoke'] as const)(
    'rejects stale-tab %s rather than changing a newly rotated QR',
    async (action) => {
      const f = fixture();
      const first = await f.service.issueContractVersionCode(id, owner);
      const changed = await f.service.rotateCode(
        QrTarget.CONTRACT_VERSION,
        id,
        owner,
        first.revision,
      );
      await expect(
        action === 'rotate'
          ? f.service.rotateCode(QrTarget.CONTRACT_VERSION, id, owner, first.revision)
          : f.service.revokeCode(QrTarget.CONTRACT_VERSION, id, owner, first.revision),
      ).rejects.toMatchObject({ response: { code: 'PUBLICATION_STATE_CHANGED' } });
      expect(
        (await f.service.getPublication(QrTarget.CONTRACT_VERSION, id, owner)).verificationCode,
      ).toBe(changed.verificationCode);
    },
  );

  it('checks ownership for reads, issuance, rotation and revocation', async () => {
    const f = fixture();
    const first = await f.service.issueContractVersionCode(id, owner);
    for (const action of [
      () => f.service.getPublication(QrTarget.CONTRACT_VERSION, id, 'other-user'),
      () => f.service.issueContractVersionCode(id, 'other-user'),
      () => f.service.rotateCode(QrTarget.CONTRACT_VERSION, id, 'other-user', 1),
      () => f.service.revokeCode(QrTarget.CONTRACT_VERSION, id, 'other-user', 1),
    ])
      await expect(action()).rejects.toMatchObject({ status: 404 });
    expect(f.row().publicCode).toBe(first.verificationCode);
    expect(f.row().revision).toBe(1);
  });

  it('keeps retrieval and revocation available even when no confirmed anchor remains', async () => {
    const f = fixture();
    const first = await f.service.issueContractVersionCode(id, owner);
    f.setAnchored(false);
    await expect(
      f.service.getPublication(QrTarget.CONTRACT_VERSION, id, owner),
    ).resolves.toMatchObject({ status: 'ACTIVE' });
    await expect(
      f.service.rotateCode(QrTarget.CONTRACT_VERSION, id, owner, first.revision),
    ).rejects.toMatchObject({ status: 404 });
    await expect(
      f.service.revokeCode(QrTarget.CONTRACT_VERSION, id, owner, first.revision),
    ).resolves.toMatchObject({ status: 'REVOKED' });
    const empty = fixture();
    empty.setAnchored(false);
    await expect(empty.service.issueContractVersionCode(id, owner)).rejects.toMatchObject({
      status: 404,
    });
    expect(empty.create).not.toHaveBeenCalled();
  });

  it('rolls back a change when its audit entry cannot be persisted', async () => {
    const f = fixture();
    const first = await f.service.issueContractVersionCode(id, owner);
    f.audit.mockRejectedValueOnce(new Error('DB error'));
    await expect(
      f.service.revokeCode(QrTarget.CONTRACT_VERSION, id, owner, first.revision),
    ).rejects.toThrow('DB error');
    expect(f.row()).toMatchObject({
      revokedAt: null,
      publicCode: first.verificationCode,
      revision: first.revision,
    });
  });

  it('serializes first-publication requests and only creates one code', async () => {
    const f = fixture();
    const results = await Promise.all(
      [1, 2, 3].map(() => f.service.issueContractVersionCode(id, owner)),
    );
    expect(new Set(results.map((r) => r.verificationCode)).size).toBe(1);
    expect(f.queryRaw).toHaveBeenCalledTimes(3);
    expect(f.create).toHaveBeenCalledTimes(1);
  });
});
