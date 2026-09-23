import {
  ConflictException,
  HttpException,
  HttpStatus,
  Injectable,
  Logger,
  UnauthorizedException,
} from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import { JwtService, type JwtSignOptions } from '@nestjs/jwt';
import { createHash, randomUUID, timingSafeEqual } from 'node:crypto';
import { PrismaService } from '../../database/prisma.service.js';
import { Prisma } from '../../generated/prisma/client.js';
import { UserResponseDto } from '../users/dto/user-response.dto.js';
import { UsersService } from '../users/users.service.js';
import type { AuthResponseDto } from './dto/auth-response.dto.js';
import type { ChangePasswordDto } from './dto/change-password.dto.js';
import type { LoginDto } from './dto/login.dto.js';
import type { RefreshTokenDto } from './dto/refresh-token.dto.js';
import type { RegisterDto } from './dto/register.dto.js';
import type { ResendRegistrationOtpDto } from './dto/resend-registration-otp.dto.js';
import type { RegistrationPendingResponseDto } from './dto/registration-pending-response.dto.js';
import { OtpService } from './otp.service.js';
import { PasswordService } from './password.service.js';
import type { VerifyRegistrationDto } from './dto/verify-registration.dto.js';
import {
  JWT_ACCESS_AUDIENCE,
  JWT_ISSUER,
  JWT_REFRESH_AUDIENCE,
  type AccessTokenPayload,
  type RefreshTokenPayload,
} from './types/jwt-payload.type.js';

interface IssuedTokenPair {
  accessToken: string;
  refreshToken: string;
  refreshTokenHash: string;
  accessTokenExpiresAt: Date;
  refreshTokenExpiresAt: Date;
}

@Injectable()
export class AuthService {
  private readonly logger = new Logger(AuthService.name);
  private readonly accessSecret: string;
  private readonly refreshSecret: string;
  private readonly accessExpiresIn: JwtSignOptions['expiresIn'];
  private readonly refreshExpiresIn: JwtSignOptions['expiresIn'];
  private readonly otpTtlSeconds: number;
  private readonly otpResendCooldownSeconds: number;
  private readonly otpMaxAttempts: number;

  constructor(
    private readonly prisma: PrismaService,
    private readonly usersService: UsersService,
    private readonly passwordService: PasswordService,
    private readonly jwtService: JwtService,
    configService: ConfigService,
    private readonly otpService: OtpService,
  ) {
    this.accessSecret = configService.getOrThrow<string>('JWT_ACCESS_SECRET');
    this.refreshSecret = configService.getOrThrow<string>('JWT_REFRESH_SECRET');
    this.accessExpiresIn = configService.getOrThrow<string>(
      'JWT_ACCESS_EXPIRES_IN',
    ) as JwtSignOptions['expiresIn'];
    this.refreshExpiresIn = configService.getOrThrow<string>(
      'JWT_REFRESH_EXPIRES_IN',
    ) as JwtSignOptions['expiresIn'];
    this.otpTtlSeconds = configService.get<number>('OTP_TTL_SECONDS', 300);
    this.otpResendCooldownSeconds = Math.min(
      configService.get<number>('OTP_RESEND_COOLDOWN_SECONDS', 60),
      this.otpTtlSeconds,
    );
    this.otpMaxAttempts = configService.get<number>('OTP_MAX_ATTEMPTS', 5);
  }

  async register(dto: RegisterDto): Promise<RegistrationPendingResponseDto> {
    const passwordHash = await this.passwordService.hash(dto.password);
    let user: UserResponseDto;

    try {
      user = await this.usersService.createAccount({
        email: dto.email.trim().toLowerCase(),
        passwordHash,
        fullName: dto.fullName.trim(),
        ...(dto.phone ? { phone: dto.phone.trim() } : {}),
      });
    } catch (error) {
      if (error instanceof Prisma.PrismaClientKnownRequestError && error.code === 'P2002') {
        throw new ConflictException({
          message: 'An account with this email already exists.',
          code: 'EMAIL_ALREADY_EXISTS',
        });
      }
      throw error;
    }

    const issuedAt = Date.now();
    const otp = this.otpService.generateOtp();
    const expiresAt = new Date(issuedAt + this.otpTtlSeconds * 1000);
    const resendAvailableAt = new Date(
      issuedAt + this.otpResendCooldownSeconds * 1000,
    );
    await this.usersService.saveRegistrationOtp(
      user.id,
      this.otpService.hashOtp(user.email, otp),
      expiresAt,
    );

    try {
      await this.otpService.sendRegistrationOtp(user.email, user.fullName, otp, expiresAt);
    } catch (error) {
      const message = error instanceof Error ? error.message : 'Unknown email delivery error.';
      this.logger.error(`Registration OTP could not be sent to ${user.email}: ${message}`);
      await this.usersService.deleteUnverifiedAccount(user.id);
      throw error;
    }

    return {
      message: 'Verification code sent to your email.',
      expiresAt,
      resendAvailableAt,
    };
  }

  async resendRegistrationOtp(
    dto: ResendRegistrationOtpDto,
  ): Promise<RegistrationPendingResponseDto> {
    const email = dto.email.trim().toLowerCase();
    const user = await this.usersService.findRegistrationByEmail(email);
    const issuedAt = Date.now();
    const expiresAt = new Date(issuedAt + this.otpTtlSeconds * 1000);
    const resendAvailableAt = new Date(
      issuedAt + this.otpResendCooldownSeconds * 1000,
    );
    const response = {
      message:
        'If an unverified account exists, a verification code has been sent.',
      expiresAt,
      resendAvailableAt,
    };

    // Keep the response generic so this endpoint cannot be used to enumerate accounts.
    if (!user || user.emailVerifiedAt) {
      return response;
    }

    const otp = this.otpService.generateOtp();
    const otpHash = this.otpService.hashOtp(user.email, otp);
    const latestCooldownExpiry = new Date(
      issuedAt +
        (this.otpTtlSeconds - this.otpResendCooldownSeconds) * 1000,
    );
    const saved = await this.usersService.saveRegistrationOtpIfResendAllowed(
      user.id,
      otpHash,
      expiresAt,
      latestCooldownExpiry,
    );

    if (!saved) {
      const previousAvailableAt = user.registrationOtpExpiresAt
        ? user.registrationOtpExpiresAt.getTime() -
          this.otpTtlSeconds * 1000 +
          this.otpResendCooldownSeconds * 1000
        : resendAvailableAt.getTime();
      const retryAfterSeconds = Math.max(
        1,
        Math.ceil((previousAvailableAt - issuedAt) / 1000),
      );

      throw new HttpException(
        {
          message: 'Please wait before requesting another verification code.',
          code: 'REGISTRATION_OTP_RESEND_TOO_SOON',
          retryAfterSeconds,
        },
        HttpStatus.TOO_MANY_REQUESTS,
      );
    }

    try {
      await this.otpService.sendRegistrationOtp(
        user.email,
        user.fullName,
        otp,
        expiresAt,
      );
    } catch (error) {
      await this.usersService.clearRegistrationOtp(user.id, otpHash);
      const message =
        error instanceof Error ? error.message : 'Unknown email delivery error.';
      this.logger.error(
        `Registration OTP could not be resent to ${user.email}: ${message}`,
      );
      throw error;
    }

    return response;
  }

  async verifyRegistration(dto: VerifyRegistrationDto): Promise<AuthResponseDto> {
    const email = dto.email.trim().toLowerCase();
    const user = await this.usersService.findRegistrationByEmail(email);
    if (!user || user.emailVerifiedAt) {
      throw this.invalidRegistrationOtpException();
    }

    const now = new Date();
    if (!user.registrationOtpHash || !user.registrationOtpExpiresAt || user.registrationOtpExpiresAt <= now) {
      throw new UnauthorizedException({
        message: 'The verification code is missing or expired.',
        code: 'REGISTRATION_OTP_EXPIRED',
      });
    }
    if (user.registrationOtpAttemptCount >= this.otpMaxAttempts) {
      throw new UnauthorizedException({
        message: 'The maximum number of verification attempts was reached.',
        code: 'REGISTRATION_OTP_ATTEMPTS_EXCEEDED',
      });
    }

    const candidateHash = this.otpService.hashOtp(email, dto.otp);
    if (!this.hashesMatch(user.registrationOtpHash, candidateHash)) {
      await this.usersService.incrementRegistrationOtpAttempt(user.id);
      throw this.invalidRegistrationOtpException();
    }

    const verified = await this.usersService.verifyRegistrationEmail(
      user.id,
      user.registrationOtpHash,
      now,
    );
    if (!verified) {
      throw this.invalidRegistrationOtpException();
    }

    return this.createSessionResponse(UserResponseDto.fromRecord(user));
  }

  async login(dto: LoginDto): Promise<AuthResponseDto> {
    const user = await this.usersService.findByEmailForAuthentication(
      dto.email.trim().toLowerCase(),
    );
    const passwordMatches = await this.passwordService.verifyWithFallback(
      user?.passwordHash ?? null,
      dto.password,
    );

    if (!user || !passwordMatches) {
      throw this.invalidCredentialsException();
    }
    if (!user.emailVerifiedAt) {
      throw new UnauthorizedException({
        message: 'Email verification is required before login.',
        code: 'EMAIL_NOT_VERIFIED',
      });
    }

    return this.createSessionResponse(UserResponseDto.fromRecord(user));
  }

  async refresh(dto: RefreshTokenDto): Promise<AuthResponseDto> {
    const payload = await this.verifyRefreshToken(dto.refreshToken);
    const currentHash = this.hashRefreshToken(dto.refreshToken);
    const session = await this.prisma.userSession.findUnique({
      where: { id: payload.sid },
      select: {
        userId: true,
        refreshTokenHash: true,
        expiresAt: true,
        revokedAt: true,
        user: {
          select: {
            id: true,
            email: true,
            phone: true,
            avatarUrl: true,
            fullName: true,
            role: true,
            createdAt: true,
            updatedAt: true,
          },
        },
      },
    });

    if (
      !session ||
      session.userId !== payload.sub ||
      session.revokedAt ||
      session.expiresAt <= new Date() ||
      !this.hashesMatch(session.refreshTokenHash, currentHash)
    ) {
      throw this.invalidRefreshTokenException();
    }

    const tokens = await this.issueTokenPair(payload.sub, payload.sid);
    const rotation = await this.prisma.userSession.updateMany({
      where: {
        id: payload.sid,
        userId: payload.sub,
        refreshTokenHash: currentHash,
        revokedAt: null,
        expiresAt: { gt: new Date() },
      },
      data: {
        refreshTokenHash: tokens.refreshTokenHash,
        expiresAt: tokens.refreshTokenExpiresAt,
      },
    });

    if (rotation.count !== 1) {
      throw this.invalidRefreshTokenException();
    }

    return this.toAuthResponse(tokens, UserResponseDto.fromRecord(session.user));
  }

  async logout(userId: string, sessionId: string): Promise<void> {
    await this.prisma.userSession.updateMany({
      where: { id: sessionId, userId, revokedAt: null },
      data: { revokedAt: new Date() },
    });
  }

  async logoutAll(userId: string): Promise<void> {
    await this.prisma.userSession.updateMany({
      where: { userId, revokedAt: null },
      data: { revokedAt: new Date() },
    });
  }

  async changePassword(userId: string, dto: ChangePasswordDto): Promise<void> {
    const user = await this.usersService.findPasswordById(userId);
    const currentPasswordMatches = user
      ? await this.passwordService.verify(user.passwordHash, dto.currentPassword)
      : false;

    if (!user || !currentPasswordMatches) {
      throw new UnauthorizedException({
        message: 'The current password is incorrect.',
        code: 'CURRENT_PASSWORD_INVALID',
      });
    }

    if (await this.passwordService.verify(user.passwordHash, dto.newPassword)) {
      throw new ConflictException({
        message: 'The new password must be different from the current password.',
        code: 'PASSWORD_UNCHANGED',
      });
    }

    const passwordHash = await this.passwordService.hash(dto.newPassword);
    await this.usersService.updatePasswordAndRevokeSessions(userId, passwordHash);
  }

  private async createSessionResponse(user: UserResponseDto): Promise<AuthResponseDto> {
    const sessionId = randomUUID();
    const tokens = await this.issueTokenPair(user.id, sessionId);

    await this.prisma.userSession.create({
      data: {
        id: sessionId,
        userId: user.id,
        refreshTokenHash: tokens.refreshTokenHash,
        expiresAt: tokens.refreshTokenExpiresAt,
      },
    });

    return this.toAuthResponse(tokens, user);
  }

  private async issueTokenPair(userId: string, sessionId: string): Promise<IssuedTokenPair> {
    const accessPayload: AccessTokenPayload = {
      sub: userId,
      sid: sessionId,
      tokenType: 'access',
    };
    const refreshPayload: RefreshTokenPayload = {
      sub: userId,
      sid: sessionId,
      tokenType: 'refresh',
    };
    const [accessToken, refreshToken] = await Promise.all([
      this.jwtService.signAsync(accessPayload, {
        secret: this.accessSecret,
        algorithm: 'HS256',
        jwtid: randomUUID(),
        issuer: JWT_ISSUER,
        audience: JWT_ACCESS_AUDIENCE,
        expiresIn: this.accessExpiresIn,
      }),
      this.jwtService.signAsync(refreshPayload, {
        secret: this.refreshSecret,
        algorithm: 'HS256',
        jwtid: randomUUID(),
        issuer: JWT_ISSUER,
        audience: JWT_REFRESH_AUDIENCE,
        expiresIn: this.refreshExpiresIn,
      }),
    ]);

    return {
      accessToken,
      refreshToken,
      refreshTokenHash: this.hashRefreshToken(refreshToken),
      accessTokenExpiresAt: this.readExpiration(accessToken),
      refreshTokenExpiresAt: this.readExpiration(refreshToken),
    };
  }

  private async verifyRefreshToken(token: string): Promise<RefreshTokenPayload> {
    try {
      const payload = await this.jwtService.verifyAsync<RefreshTokenPayload>(token, {
        secret: this.refreshSecret,
        algorithms: ['HS256'],
        issuer: JWT_ISSUER,
        audience: JWT_REFRESH_AUDIENCE,
      });
      if (payload.tokenType !== 'refresh' || !payload.sub || !payload.sid) {
        throw this.invalidRefreshTokenException();
      }
      return payload;
    } catch {
      throw this.invalidRefreshTokenException();
    }
  }

  private readExpiration(token: string): Date {
    const payload = this.jwtService.decode<AccessTokenPayload | RefreshTokenPayload>(token);
    if (!payload?.exp) {
      throw new Error('Issued JWT does not contain an expiration claim.');
    }
    return new Date(payload.exp * 1000);
  }

  private hashRefreshToken(token: string): string {
    return createHash('sha256').update(token).digest('hex');
  }

  private hashesMatch(storedHash: string, candidateHash: string): boolean {
    const stored = Buffer.from(storedHash, 'hex');
    const candidate = Buffer.from(candidateHash, 'hex');
    return stored.length === candidate.length && timingSafeEqual(stored, candidate);
  }

  private toAuthResponse(tokens: IssuedTokenPair, user: UserResponseDto): AuthResponseDto {
    return {
      accessToken: tokens.accessToken,
      refreshToken: tokens.refreshToken,
      tokenType: 'Bearer',
      accessTokenExpiresAt: tokens.accessTokenExpiresAt,
      refreshTokenExpiresAt: tokens.refreshTokenExpiresAt,
      user,
    };
  }

  private invalidCredentialsException(): UnauthorizedException {
    return new UnauthorizedException({
      message: 'Email or password is incorrect.',
      code: 'INVALID_CREDENTIALS',
    });
  }

  private invalidRefreshTokenException(): UnauthorizedException {
    return new UnauthorizedException({
      message: 'The refresh token is invalid, expired, revoked, or already used.',
      code: 'REFRESH_TOKEN_INVALID',
    });
  }

  private invalidRegistrationOtpException(): UnauthorizedException {
    return new UnauthorizedException({
      message: 'The verification code is invalid.',
      code: 'REGISTRATION_OTP_INVALID',
    });
  }
}
