import { UnauthorizedException } from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import { JwtService } from '@nestjs/jwt';
import { jest } from '@jest/globals';
import { PrismaService } from '../../database/prisma.service.js';
import { UserRole } from '../../generated/prisma/enums.js';
import { UsersService } from '../users/users.service.js';
import { AuthService } from './auth.service.js';
import { PasswordService } from './password.service.js';

describe('AuthService', () => {
  const now = new Date();
  const userRecord = {
    id: '14123c76-568f-4746-8377-0dc8b8186204',
    email: 'user@example.com',
    phone: null,
    fullName: 'Test User',
    role: UserRole.USER,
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
  const usersService = {
    findByEmailForAuthentication,
  } as unknown as UsersService;
  const passwordService = new PasswordService();
  const jwtService = new JwtService();
  const configService = new ConfigService({
    JWT_ACCESS_SECRET: 'access-secret-with-at-least-32-characters',
    JWT_REFRESH_SECRET: 'refresh-secret-with-at-least-32-characters',
    JWT_ACCESS_EXPIRES_IN: '15m',
    JWT_REFRESH_EXPIRES_IN: '30d',
  });
  const service = new AuthService(prisma, usersService, passwordService, jwtService, configService);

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
    expect(response.user).toEqual(userRecord);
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
