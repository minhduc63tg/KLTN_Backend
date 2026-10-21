import { BadRequestException } from '@nestjs/common';
import { jest } from '@jest/globals';
import { createHash } from 'node:crypto';
import { PrismaService } from '../../database/prisma.service.js';
import { PasswordResetService } from './password-reset.service.js';
import { OtpService } from './otp.service.js';
import { PasswordService } from './password.service.js';
import { RequestThrottleService } from './request-throttle.service.js';

const hash = (s: string) => createHash('sha256').update(s).digest('hex');
const mock = () => jest.fn<(...args: any[]) => Promise<any>>();
function fixture() {
  const tx = {
    passwordResetToken: {
      findUnique: mock(),
      upsert: mock().mockResolvedValue({}),
      updateMany: mock().mockResolvedValue({ count: 1 }),
    },
    user: { findUnique: mock(), updateMany: mock().mockResolvedValue({ count: 1 }) },
    userSession: { updateMany: mock().mockResolvedValue({ count: 3 }) },
    auditLog: { create: mock().mockResolvedValue({}) },
  };
  const prisma = {
    ...tx,
    $transaction: jest.fn(async (work: (client: typeof tx) => Promise<void>) => work(tx)),
  };
  const mail = { sendPasswordResetLink: mock().mockResolvedValue(undefined) };
  const passwords = { hash: mock().mockResolvedValue('new-password-hash') };
  const throttle = {
    require: mock().mockResolvedValue(undefined),
    cooldown: mock().mockResolvedValue(true),
    allow: mock().mockResolvedValue(true),
  };
  const reset = {
    id: 'reset-id',
    userId: 'user-id',
    tokenHash: hash('T'.repeat(43)),
    credentialHash: hash('old-password-hash'),
    expiresAt: new Date(Date.now() + 60_000),
    usedAt: null,
    user: { emailVerifiedAt: new Date(), passwordHash: 'old-password-hash' },
  };
  tx.passwordResetToken.findUnique.mockResolvedValue(reset);
  tx.user.findUnique.mockResolvedValue({
    id: 'user-id',
    emailVerifiedAt: new Date(),
    passwordHash: 'old-password-hash',
  });
  return {
    tx,
    prisma,
    mail,
    passwords,
    throttle,
    reset,
    service: new PasswordResetService(
      prisma as unknown as PrismaService,
      passwords as unknown as PasswordService,
      mail as unknown as OtpService,
      throttle as unknown as RequestThrottleService,
    ),
  };
}
const flushDelivery = () => new Promise<void>((resolve) => setImmediate(resolve));

describe('PasswordResetService', () => {
  it('returns a generic response and stores only the digest of a 256-bit one-use token', async () => {
    const f = fixture();
    const response = await f.service.request({ email: '  USER@Example.com ' }, '127.0.0.1');
    await flushDelivery();
    expect(response).toEqual({ message: expect.any(String), resendAvailableAt: expect.any(Date) });
    const [email, token, expires] = f.mail.sendPasswordResetLink.mock.calls[0]!;
    expect(email).toBe('user@example.com');
    expect(token).toMatch(/^[A-Za-z0-9_-]{43}$/);
    expect(expires.getTime() - Date.now()).toBeLessThanOrEqual(900_000);
    expect(f.tx.passwordResetToken.upsert).toHaveBeenCalledWith(
      expect.objectContaining({
        create: expect.objectContaining({
          tokenHash: hash(token),
          credentialHash: hash('old-password-hash'),
        }),
      }),
    );
    expect(JSON.stringify(f.tx.passwordResetToken.upsert.mock.calls)).not.toContain(token);
    expect(JSON.stringify(response)).not.toContain(token);
  });
  it.each([null, { id: 'unverified', emailVerifiedAt: null }])(
    'does not send mail or issue a reset for an unknown/unverified account',
    async (user) => {
      const f = fixture();
      f.tx.user.findUnique.mockResolvedValue(user);
      const response = await f.service.request({ email: 'unknown@example.com' }, 'test-ip');
      await flushDelivery();
      expect(response.message).toContain('If a verified account exists');
      expect(f.mail.sendPasswordResetLink).not.toHaveBeenCalled();
      expect(f.tx.passwordResetToken.upsert).not.toHaveBeenCalled();
    },
  );
  it('does not await account lookup/provider latency in the public response', async () => {
    const f = fixture();
    f.tx.user.findUnique.mockImplementation(() => new Promise(() => {}));
    await expect(
      f.service.request({ email: 'user@example.com' }, 'test-ip'),
    ).resolves.toHaveProperty('resendAvailableAt');
  });
  it('silently applies the same email cooldown regardless of account existence', async () => {
    const f = fixture();
    f.throttle.cooldown.mockResolvedValue(false);
    await expect(
      f.service.request({ email: 'user@example.com' }, 'test-ip'),
    ).resolves.toHaveProperty('resendAvailableAt');
    expect(f.tx.user.findUnique).not.toHaveBeenCalled();
  });
  it('invalidates only the failed email token, without replacing a newer recovery token', async () => {
    const f = fixture();
    f.mail.sendPasswordResetLink.mockRejectedValue(new Error('private provider detail'));
    await f.service.request({ email: 'user@example.com' }, 'test-ip');
    await flushDelivery();
    const token = f.mail.sendPasswordResetLink.mock.calls[0]![1] as string;
    expect(f.tx.passwordResetToken.updateMany).toHaveBeenCalledWith({
      where: { userId: 'user-id', tokenHash: hash(token), usedAt: null },
      data: { usedAt: expect.any(Date) },
    });
  });
  it.each(['missing', 'expired', 'used', 'credentials-changed', 'unverified'])(
    'rejects %s recovery state without hashing or changing a password',
    async (state) => {
      const f = fixture();
      f.tx.passwordResetToken.findUnique.mockResolvedValue(
        state === 'missing'
          ? null
          : {
              ...f.reset,
              ...(state === 'expired' ? { expiresAt: new Date(0) } : {}),
              ...(state === 'used' ? { usedAt: new Date() } : {}),
              ...(state === 'credentials-changed'
                ? { credentialHash: hash('different-password') }
                : {}),
              ...(state === 'unverified'
                ? { user: { ...f.reset.user, emailVerifiedAt: null } }
                : {}),
            },
      );
      await expect(
        f.service.reset({ token: 'T'.repeat(43), newPassword: 'new-password-12345' }, 'test-ip'),
      ).rejects.toBeInstanceOf(BadRequestException);
      expect(f.passwords.hash).not.toHaveBeenCalled();
      expect(f.prisma.$transaction).not.toHaveBeenCalled();
    },
  );
  it('consumes the token, updates the password and revokes every session in one transaction', async () => {
    const f = fixture();
    await f.service.reset({ token: 'T'.repeat(43), newPassword: 'new-password-12345' }, 'test-ip');
    expect(f.tx.passwordResetToken.updateMany).toHaveBeenCalledWith(
      expect.objectContaining({
        where: expect.objectContaining({
          tokenHash: f.reset.tokenHash,
          usedAt: null,
          expiresAt: { gt: expect.any(Date) },
        }),
      }),
    );
    expect(f.tx.user.updateMany).toHaveBeenCalledWith(
      expect.objectContaining({
        where: expect.objectContaining({ id: 'user-id', passwordHash: 'old-password-hash' }),
        data: { passwordHash: 'new-password-hash' },
      }),
    );
    expect(f.tx.userSession.updateMany).toHaveBeenCalledWith({
      where: { userId: 'user-id', revokedAt: null },
      data: { revokedAt: expect.any(Date) },
    });
    expect(JSON.stringify(f.tx.auditLog.create.mock.calls)).not.toContain('new-password-12345');
  });
  it('prevents two requests from consuming the same recovery token', async () => {
    const f = fixture();
    f.tx.passwordResetToken.updateMany.mockResolvedValue({ count: 0 });
    await expect(
      f.service.reset({ token: 'T'.repeat(43), newPassword: 'new-password-12345' }, 'test-ip'),
    ).rejects.toThrow();
    expect(f.tx.user.updateMany).not.toHaveBeenCalled();
    expect(f.tx.userSession.updateMany).not.toHaveBeenCalled();
  });
  it('fails atomically if credentials changed while the new password was being hashed', async () => {
    const f = fixture();
    f.tx.user.updateMany.mockResolvedValue({ count: 0 });
    await expect(
      f.service.reset({ token: 'T'.repeat(43), newPassword: 'new-password-12345' }, 'test-ip'),
    ).rejects.toThrow();
    expect(f.tx.userSession.updateMany).not.toHaveBeenCalled();
  });
});
