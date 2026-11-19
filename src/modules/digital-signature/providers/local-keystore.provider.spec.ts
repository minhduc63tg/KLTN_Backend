import { jest } from '@jest/globals';
import type { ConfigService } from '@nestjs/config';
import { createHash, verify, X509Certificate } from 'node:crypto';
import type { PrismaService } from '../../../database/prisma.service.js';
import {
  certificateValidity,
  createRootCa,
  isIssuedBy,
  issueCertificate,
  pemToDer,
} from '../pki/ca-demo.js';
import type { CaDemoService } from '../pki/ca-demo.service.js';
import {
  HASH_ALGORITHM_SHA256,
  SIGN_ALGORITHM_RSA_PKCS1,
  type SigningSubject,
} from '../signing-provider.interface.js';
import { LocalKeystoreProvider } from './local-keystore.provider.js';

type Row = Record<string, unknown> & { id: string; certificatePem: string; createdAt: Date };

function createProvider() {
  const root = createRootCa({ commonName: 'Spec Root (CA nội bộ)', country: 'VN' });
  const rows: Row[] = [];
  const matches = (row: Row, where: Record<string, unknown>) =>
    Object.entries(where).every(([key, value]) => {
      if (key === 'notAfter') return (row.notAfter as Date) > (value as { gt: Date }).gt;
      return row[key] === value;
    });
  const signingCredential = {
    findMany: jest.fn(async ({ where }: { where: Record<string, unknown> }) =>
      rows.filter((row) => matches(row, where)),
    ),
    findFirst: jest.fn(
      async ({ where }: { where: Record<string, unknown> }) =>
        rows.find((row) => matches(row, where)) ?? null,
    ),
    create: jest.fn(async ({ data }: { data: Record<string, unknown> }) => {
      const row = { revokedAt: null, createdAt: new Date(), ...data } as Row;
      rows.push(row);
      return row;
    }),
    updateMany: jest.fn(async () => ({ count: 0 })),
    findUnique: jest.fn(
      async ({ where }: { where: { id: string } }) =>
        rows.find((row) => row.id === where.id) ?? null,
    ),
    update: jest.fn(
      async ({ where, data }: { where: { id: string }; data: Record<string, unknown> }) => {
        const row = rows.find((candidate) => candidate.id === where.id)!;
        Object.assign(row, data);
        return row;
      },
    ),
  };
  const queryRaw = jest.fn(async () => [{ '?column?': 1 }]);
  const prisma = {
    signingCredential,
    $transaction: jest.fn(async (fn: (tx: unknown) => Promise<unknown>) =>
      fn({ signingCredential, $queryRaw: queryRaw }),
    ),
  } as unknown as PrismaService;
  const caDemo = {
    getRootCertificatePem: () => root.certificatePem,
    isIssuedByCurrentRoot: (pem: string) => isIssuedBy(root.certificatePem, pem),
    certificateValidity,
    issueSigningCertificate: (subject: { commonName: string; email?: string }, days: number) =>
      issueCertificate(root, subject, { profile: 'DOCUMENT_SIGNING', validDays: days }),
  } as unknown as CaDemoService;
  const settings = { secret: 'spec-secret-0123456789-0123456789-abcdef' };
  const config = {
    get: (key: string) => (key === 'SIGNING_KEYSTORE_SECRET' ? settings.secret : undefined),
  } as unknown as ConfigService;
  return {
    provider: new LocalKeystoreProvider(prisma, caDemo, config),
    rows,
    root,
    queryRaw,
    settings,
  };
}

const user: SigningSubject = {
  kind: 'REGISTERED_USER',
  userId: '0b1c3a3e-6f53-4d3c-9f43-2d0d2a5e9a11',
  fullName: 'Nguyễn Văn An',
  email: 'an@example.test',
};
const options = {
  hashAlgorithmOid: HASH_ALGORITHM_SHA256,
  signAlgorithmOid: SIGN_ALGORITHM_RSA_PKCS1,
};
const sha256 = (text: string) => createHash('sha256').update(text).digest();

describe('LocalKeystoreProvider', () => {
  it('issues one credential per user on demand and reuses it', async () => {
    const { provider, rows, root, queryRaw } = createProvider();
    const first = await provider.ensureCredential(user);
    const second = await provider.ensureCredential(user);
    expect(second).toBe(first);
    expect(rows).toHaveLength(1);
    expect(queryRaw).toHaveBeenCalledTimes(1);
    expect(rows[0].keystore).toBeInstanceOf(Uint8Array);
    expect(String(rows[0].certificatePem)).not.toContain('PRIVATE KEY');

    const info = await provider.getCredentialInfo(first);
    expect(info.certificateChain).toHaveLength(2);
    expect(info.certificateChain[1].equals(pemToDer(root.certificatePem))).toBe(true);
  }, 60_000);

  it('signs exactly the authorized hashes for the authenticated owner', async () => {
    const { provider } = createProvider();
    const credentialId = await provider.ensureCredential(user);
    const message = 'signed attributes DER';
    const hashes = [sha256(message)];
    const context = {
      method: 'ACCOUNT_SESSION' as const,
      signerId: 'signer-1',
      userId: user.kind === 'REGISTERED_USER' ? user.userId : '',
      authenticatedAt: new Date(),
    };
    const sad = await provider.authorize(credentialId, hashes, context);
    const [signature] = await provider.signHash(sad, hashes, options);

    const info = await provider.getCredentialInfo(credentialId);
    const publicKey = new X509Certificate(info.certificateChain[0]).publicKey;
    expect(verify('sha256', Buffer.from(message), publicKey, signature)).toBe(true);

    await expect(provider.signHash(sad, [sha256('something else')], options)).rejects.toMatchObject(
      { response: { code: 'SIGNING_AUTHORIZATION_INVALID' } },
    );
    await expect(
      provider.signHash({ ...sad, expiresAt: new Date(Date.now() - 1) }, hashes, options),
    ).rejects.toMatchObject({ response: { code: 'SIGNING_AUTHORIZATION_INVALID' } });
  }, 60_000);

  it('rejects another identity or the wrong authorization method', async () => {
    const { provider } = createProvider();
    const credentialId = await provider.ensureCredential(user);
    const hashes = [sha256('x')];
    await expect(
      provider.authorize(credentialId, hashes, {
        method: 'ACCOUNT_SESSION',
        signerId: 's',
        userId: 'someone-else',
        authenticatedAt: new Date(),
      }),
    ).rejects.toMatchObject({ response: { code: 'SIGNING_CREDENTIAL_NOT_AUTHORIZED' } });
    await expect(
      provider.authorize(credentialId, hashes, {
        method: 'GUEST_OTP',
        signerId: 's',
        authenticatedAt: new Date(),
      }),
    ).rejects.toMatchObject({ response: { code: 'SIGNING_CREDENTIAL_NOT_AUTHORIZED' } });
  }, 60_000);

  it('issues guest credentials bound to the signer row', async () => {
    const { provider, rows } = createProvider();
    const guest: SigningSubject = {
      kind: 'GUEST_SIGNER',
      signerId: '7d4e0f7c-3a1b-4f0e-8a0c-2a3b4c5d6e7f',
      fullName: 'Trần Thị Bình',
      email: 'binh@example.test',
    };
    const credentialId = await provider.ensureCredential(guest);
    expect(rows[0]).toMatchObject({ signerId: guest.signerId, userId: null });
    const sad = await provider.authorize(credentialId, [sha256('g')], {
      method: 'GUEST_OTP',
      signerId: guest.signerId,
      authenticatedAt: new Date(),
    });
    await expect(provider.signHash(sad, [sha256('g')], options)).resolves.toHaveLength(1);
  }, 60_000);

  it('re-issues a certificate after SIGNING_KEYSTORE_SECRET is rotated', async () => {
    const { provider, rows, settings } = createProvider();
    const before = await provider.ensureCredential(user);
    settings.secret = 'rotated-secret-0123456789-0123456789-xyz';

    const after = await provider.ensureCredential(user);
    expect(after).not.toBe(before);
    expect(rows.find((row) => row.id === before)?.revokedAt).toBeInstanceOf(Date);
    const sad = await provider.authorize(after, [sha256('r')], {
      method: 'ACCOUNT_SESSION',
      signerId: 's',
      userId: user.kind === 'REGISTERED_USER' ? user.userId : '',
      authenticatedAt: new Date(),
    });
    await expect(provider.signHash(sad, [sha256('r')], options)).resolves.toHaveLength(1);
  }, 60_000);

  it('refuses to touch credentials when the secret is missing', async () => {
    const { provider, rows, settings } = createProvider();
    await provider.ensureCredential(user);
    settings.secret = '';
    await expect(provider.ensureCredential(user)).rejects.toMatchObject({
      response: { code: 'SIGNING_KEYSTORE_SECRET_MISSING' },
    });
    expect(rows[0].revokedAt).toBeNull();
  }, 60_000);
});
