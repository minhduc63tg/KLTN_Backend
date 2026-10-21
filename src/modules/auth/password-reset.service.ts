import { BadRequestException, ConflictException, Injectable, Logger } from '@nestjs/common';
import { createHash, randomBytes } from 'node:crypto';
import { PrismaService } from '../../database/prisma.service.js';
import { Prisma } from '../../generated/prisma/client.js';
import type {
  ForgotPasswordDto,
  PasswordResetRequestedDto,
  ResetPasswordDto,
} from './dto/password-reset.dto.js';
import { OtpService } from './otp.service.js';
import { PasswordService } from './password.service.js';
import { RequestThrottleService } from './request-throttle.service.js';

const sha256 = (value: string): string => createHash('sha256').update(value).digest('hex');

@Injectable()
export class PasswordResetService {
  private readonly logger = new Logger(PasswordResetService.name);
  constructor(
    private readonly prisma: PrismaService,
    private readonly passwords: PasswordService,
    private readonly mail: OtpService,
    private readonly throttle: RequestThrottleService,
  ) {}

  async request(dto: ForgotPasswordDto, ip: string): Promise<PasswordResetRequestedDto> {
    await this.throttle.require('reset-request-ip', ip, 30, 3600);
    const email = dto.email.trim().toLowerCase();
    const response = {
      message:
        'If a verified account exists, a password reset link will be sent. Check your inbox and spam folder.',
      resendAvailableAt: new Date(Date.now() + 60_000),
    };
    // Apply the same email rate limits to existing and unknown accounts, without revealing which.
    if (!(await this.throttle.cooldown('reset-email', email, 60))) return response;
    if (!(await this.throttle.allow('reset-email-hour', email, 5, 3600))) return response;
    const token = randomBytes(32).toString('base64url');
    // Account lookup, persistence and provider latency all stay outside the public response.
    void this.deliverRecovery(email, token).catch(() => {
      this.logger.warn(
        'A password recovery email could not be submitted; the user may request a new link.',
      );
    });
    return response;
  }

  private async deliverRecovery(email: string, token: string): Promise<void> {
    const user = await this.prisma.user.findUnique({
      where: { email },
      select: { id: true, emailVerifiedAt: true, passwordHash: true },
    });
    if (!user?.emailVerifiedAt) return;
    const tokenHash = sha256(token);
    const expiresAt = new Date(Date.now() + 15 * 60_000);
    await this.prisma.passwordResetToken.upsert({
      where: { userId: user.id },
      create: { userId: user.id, tokenHash, credentialHash: sha256(user.passwordHash), expiresAt },
      update: {
        tokenHash,
        credentialHash: sha256(user.passwordHash),
        expiresAt,
        usedAt: null,
        createdAt: new Date(),
      },
    });
    // Do not wait on provider latency in a public response: it would expose account existence.
    // Raw tokens exist only in this short-lived delivery call, never in logs, DB or API responses.
    try {
      await this.mail.sendPasswordResetLink(email, token, expiresAt);
    } catch {
      await this.prisma.passwordResetToken.updateMany({
        where: { userId: user.id, tokenHash, usedAt: null },
        data: { usedAt: new Date() },
      });
      this.logger.warn(
        'A password recovery email could not be submitted; the user may request a new link.',
      );
    }
  }

  async reset(dto: ResetPasswordDto, ip: string): Promise<void> {
    await this.throttle.require('reset-submit-ip', ip, 20, 600);
    const tokenHash = sha256(dto.token);
    const reset = await this.prisma.passwordResetToken.findUnique({
      where: { tokenHash },
      include: { user: { select: { passwordHash: true, emailVerifiedAt: true } } },
    });
    if (
      !reset ||
      reset.usedAt ||
      reset.expiresAt <= new Date() ||
      !reset.user.emailVerifiedAt ||
      reset.credentialHash !== sha256(reset.user.passwordHash)
    )
      throw this.invalid();
    const passwordHash = await this.passwords.hash(dto.newPassword);
    try {
      await this.prisma.$transaction(
        async (tx) => {
          const now = new Date();
          const consumed = await tx.passwordResetToken.updateMany({
            where: { id: reset.id, tokenHash, usedAt: null, expiresAt: { gt: now } },
            data: { usedAt: now },
          });
          if (consumed.count !== 1) throw this.invalid();
          const changed = await tx.user.updateMany({
            where: {
              id: reset.userId,
              passwordHash: reset.user.passwordHash,
              emailVerifiedAt: { not: null },
            },
            data: { passwordHash },
          });
          if (changed.count !== 1) throw this.invalid();
          await tx.userSession.updateMany({
            where: { userId: reset.userId, revokedAt: null },
            data: { revokedAt: now },
          });
          await tx.auditLog.create({
            data: {
              entityType: 'USER',
              entityId: reset.userId,
              action: 'PASSWORD_RESET',
              actorId: reset.userId,
              actorType: 'USER',
              metadata: { sessionsRevoked: true },
            },
          });
        },
        { isolationLevel: Prisma.TransactionIsolationLevel.Serializable },
      );
    } catch (error) {
      if (error instanceof Prisma.PrismaClientKnownRequestError && error.code === 'P2034')
        throw new ConflictException({
          message: 'Recovery state changed. Request a new link.',
          code: 'PASSWORD_RESET_INVALID',
        });
      throw error;
    }
  }

  private invalid(): BadRequestException {
    return new BadRequestException({
      message: 'The password reset link is invalid, expired or already used. Request a new link.',
      code: 'PASSWORD_RESET_INVALID',
    });
  }
}
