import { HttpException, HttpStatus, UnauthorizedException } from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import { JwtService } from '@nestjs/jwt';
import { jest } from '@jest/globals';
import { PrismaService } from '../../database/prisma.service.js';
import { UserRole } from '../../generated/prisma/enums.js';
import { UsersService } from '../users/users.service.js';
import { AuthService } from './auth.service.js';
import { OtpService } from './otp.service.js';
import { PasswordService } from './password.service.js';

describe('AuthService', () => {
  const now = new Date();
  const userRecord = {
    id: '14123c76-568f-4746-8377-0dc8b8186204',
    email: 'user@example.com',
    phone: null,
    fullName: 'Test User',
    role: UserRole.USER,
    emailVerifiedAt: now,
    createdAt: now,
    updatedAt: now,
  };
  const sessionCreate = jest.fn();
  const sessionFindUnique = jest.fn();
  const sessionUpdateMany = jest.fn();
  const prisma = {
    userSession: {
      create: sessionCreate,
      findUnique: sessionFindUnique,
      updateMany: sessionUpdateMany,
    },
  } as unknown as PrismaService;
  const findByEmailForAuthentication = jest.fn();
  const createAccount = jest.fn();
  const saveRegistrationOtp = jest.fn();
  const saveRegistrationOtpIfResendAllowed = jest.fn();
  const clearRegistrationOtp = jest.fn();
  const findRegistrationByEmail = jest.fn();
  const incrementRegistrationOtpAttempt = jest.fn();
  const verifyRegistrationEmail = jest.fn();
  const deleteUnverifiedAccount = jest.fn();
  const usersService = {
    findByEmailForAuthentication,
    createAccount,
    saveRegistrationOtp,
    saveRegistrationOtpIfResendAllowed,
    clearRegistrationOtp,
    findRegistrationByEmail,
    incrementRegistrationOtpAttempt,
    verifyRegistrationEmail,
    deleteUnverifiedAccount,
  } as unknown as UsersService;
  const otpService = {
    generateOtp: jest.fn(),
    hashOtp: jest.fn(),
    sendRegistrationOtp: jest.fn(),
  } as unknown as OtpService;
  const passwordService = new PasswordService();
  const jwtService = new JwtService();
  const configService = new ConfigService({
    JWT_ACCESS_SECRET: 'access-secret-with-at-least-32-characters',
    JWT_REFRESH_SECRET: 'refresh-secret-with-at-least-32-characters',
    JWT_ACCESS_EXPIRES_IN: '15m',
    JWT_REFRESH_EXPIRES_IN: '30d',
    OTP_TTL_SECONDS: 300,
    OTP_RESEND_COOLDOWN_SECONDS: 60,
    OTP_MAX_ATTEMPTS: 5,
  });
  const service = new AuthService(
    prisma,
    usersService,
    passwordService,
    jwtService,
    configService,
    otpService,
  );

  beforeEach(() => {
    jest.clearAllMocks();
  });

  it('creates a session and stores only the refresh-token hash on login', async () => {
    const passwordHash = await passwordService.hash('correct-password-123');
    findByEmailForAuthentication.mockResolvedValue({ ...userRecord, passwordHash });
    sessionCreate.mockResolvedValue({});

    const response = await service.login({
      email: 'USER@example.com',
      password: 'correct-password-123',
    });

    expect(response.tokenType).toBe('Bearer');
    expect(response.user).toMatchObject({
      id: userRecord.id,
      email: userRecord.email,
      fullName: userRecord.fullName,
      role: userRecord.role,
    });
    expect(sessionCreate).toHaveBeenCalledTimes(1);
    const sessionData = sessionCreate.mock.calls[0][0].data as {
      refreshTokenHash: string;
    };
    expect(sessionData.refreshTokenHash).toHaveLength(64);
    expect(sessionData.refreshTokenHash).not.toBe(response.refreshToken);
  });

  it('returns the same generic error for an unknown account', async () => {
    findByEmailForAuthentication.mockResolvedValue(null);

    await expect(
      service.login({ email: 'missing@example.com', password: 'incorrect-password' }),
    ).rejects.toMatchObject<UnauthorizedException>({
      response: expect.objectContaining({ code: 'INVALID_CREDENTIALS' }),
    });
  });

  it('sends a registration OTP and does not create a session before verification', async () => {
    createAccount.mockResolvedValue(userRecord);
    otpService.generateOtp.mockReturnValue('123456');
    otpService.hashOtp.mockReturnValue('otp-hash');
    saveRegistrationOtp.mockResolvedValue(undefined);
    otpService.sendRegistrationOtp.mockResolvedValue(undefined);

    const response = await service.register({
      email: 'USER@example.com',
      password: 'correct-password-123',
      fullName: 'Test User',
    });

    expect(response.message).toBe('Verification code sent to your email.');
    expect(response.resendAvailableAt).toBeInstanceOf(Date);
    expect(otpService.sendRegistrationOtp).toHaveBeenCalledWith(
      userRecord.email,
      userRecord.fullName,
      '123456',
      expect.any(Date),
    );
    expect(sessionCreate).not.toHaveBeenCalled();
  });

  it('atomically replaces a pending registration OTP after the resend cooldown', async () => {
    const unverifiedUser = {
      ...userRecord,
      emailVerifiedAt: null,
      registrationOtpHash: 'old-otp-hash',
      registrationOtpExpiresAt: new Date(Date.now() - 1_000),
      registrationOtpAttemptCount: 5,
    };
    findRegistrationByEmail.mockResolvedValue(unverifiedUser);
    otpService.generateOtp.mockReturnValue('654321');
    otpService.hashOtp.mockReturnValue('new-otp-hash');
    saveRegistrationOtpIfResendAllowed.mockResolvedValue(true);
    otpService.sendRegistrationOtp.mockResolvedValue(undefined);

    const response = await service.resendRegistrationOtp({
      email: 'USER@example.com',
    });

    expect(saveRegistrationOtpIfResendAllowed).toHaveBeenCalledWith(
      userRecord.id,
      'new-otp-hash',
      expect.any(Date),
      expect.any(Date),
    );
    expect(otpService.sendRegistrationOtp).toHaveBeenCalledWith(
      userRecord.email,
      userRecord.fullName,
      '654321',
      response.expiresAt,
    );
    expect(response.resendAvailableAt).toBeInstanceOf(Date);
  });

  it('rate-limits registration OTP resend requests inside the cooldown', async () => {
    findRegistrationByEmail.mockResolvedValue({
      ...userRecord,
      emailVerifiedAt: null,
      registrationOtpHash: 'old-otp-hash',
      registrationOtpExpiresAt: new Date(Date.now() + 300_000),
      registrationOtpAttemptCount: 0,
    });
    otpService.generateOtp.mockReturnValue('654321');
    otpService.hashOtp.mockReturnValue('new-otp-hash');
    saveRegistrationOtpIfResendAllowed.mockResolvedValue(false);

    await expect(
      service.resendRegistrationOtp({ email: userRecord.email }),
    ).rejects.toMatchObject<HttpException>({
      status: HttpStatus.TOO_MANY_REQUESTS,
      response: expect.objectContaining({
        code: 'REGISTRATION_OTP_RESEND_TOO_SOON',
      }),
    });
    expect(otpService.sendRegistrationOtp).not.toHaveBeenCalled();
  });

  it('returns a generic resend response when no pending registration exists', async () => {
    findRegistrationByEmail.mockResolvedValue(null);

    const response = await service.resendRegistrationOtp({
      email: 'missing@example.com',
    });

    expect(response.message).toContain('If an unverified account exists');
    expect(otpService.sendRegistrationOtp).not.toHaveBeenCalled();
  });

  it('verifies the registration OTP and creates a session', async () => {
    const unverifiedUser = {
      ...userRecord,
      emailVerifiedAt: null,
      registrationOtpHash: 'otp-hash',
      registrationOtpExpiresAt: new Date(Date.now() + 60_000),
      registrationOtpAttemptCount: 0,
    };
    findRegistrationByEmail.mockResolvedValue(unverifiedUser);
    otpService.hashOtp.mockReturnValue('otp-hash');
    verifyRegistrationEmail.mockResolvedValue(true);
    sessionCreate.mockResolvedValue({});

    const response = await service.verifyRegistration({
      email: userRecord.email,
      otp: '123456',
    });

    expect(verifyRegistrationEmail).toHaveBeenCalledWith(
      userRecord.id,
      'user@example.com',
      'otp-hash',
      expect.any(Date),
    );
    expect(response.user).toMatchObject({
      id: userRecord.id,
      email: userRecord.email,
      fullName: userRecord.fullName,
      role: userRecord.role,
    });
    expect(sessionCreate).toHaveBeenCalledTimes(1);
  });

  it('rotates a refresh token atomically and rejects reuse of the old token', async () => {
    const passwordHash = await passwordService.hash('correct-password-123');
    findByEmailForAuthentication.mockResolvedValue({ ...userRecord, passwordHash });
    sessionCreate.mockResolvedValue({});
    const login = await service.login({
      email: userRecord.email,
      password: 'correct-password-123',
    });
    const createdSession = sessionCreate.mock.calls[0][0].data as {
      id: string;
      userId: string;
      refreshTokenHash: string;
      expiresAt: Date;
    };
    sessionFindUnique.mockResolvedValue({
      userId: createdSession.userId,
      refreshTokenHash: createdSession.refreshTokenHash,
      expiresAt: createdSession.expiresAt,
      revokedAt: null,
      user: userRecord,
    });
    sessionUpdateMany.mockResolvedValue({ count: 1 });

    const refreshed = await service.refresh({ refreshToken: login.refreshToken });

    expect(refreshed.refreshToken).not.toBe(login.refreshToken);
    expect(sessionUpdateMany).toHaveBeenCalledWith(
      expect.objectContaining({
        where: expect.objectContaining({ refreshTokenHash: createdSession.refreshTokenHash }),
        data: expect.objectContaining({ refreshTokenHash: expect.any(String) }),
      }),
    );

    const rotatedHash = sessionUpdateMany.mock.calls[0][0].data.refreshTokenHash as string;
    sessionFindUnique.mockResolvedValue({
      userId: createdSession.userId,
      refreshTokenHash: rotatedHash,
      expiresAt: refreshed.refreshTokenExpiresAt,
      revokedAt: null,
      user: userRecord,
    });

    await expect(service.refresh({ refreshToken: login.refreshToken })).rejects.toMatchObject({
      response: expect.objectContaining({ code: 'REFRESH_TOKEN_INVALID' }),
    });
  });
});
