import { Global, Module, ValidationPipe, type INestApplication } from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import { JwtService } from '@nestjs/jwt';
import { Test } from '@nestjs/testing';
import { jest } from '@jest/globals';
import request from 'supertest';
import { PrismaService } from '../../database/prisma.service.js';
import { OtpService } from '../auth/otp.service.js';
import { PasswordResetService } from '../auth/password-reset.service.js';
import { JWT_ACCESS_AUDIENCE, JWT_ISSUER } from '../auth/types/jwt-payload.type.js';
import { UsersService } from '../users/users.service.js';
import { NotificationWorkerService } from './notification-worker.service.js';
import { NotificationsModule } from './notifications.module.js';
import { NotificationsService } from './notifications.service.js';

const secret = 'notification-module-test-only-secret';
const settings: Record<string, unknown> = {
  JWT_ACCESS_SECRET: secret,
  JWT_REFRESH_SECRET: 'test-only-other-refresh-secret',
  JWT_ACCESS_EXPIRES_IN: '15m',
  JWT_REFRESH_EXPIRES_IN: '30d',
  NOTIFICATIONS_ENABLED: 'false',
};
@Global()
@Module({
  providers: [
    { provide: PrismaService, useValue: {} },
    {
      provide: ConfigService,
      useValue: {
        get: (key: string, fallback?: unknown) => settings[key] ?? fallback,
        getOrThrow: (key: string) => settings[key],
      },
    },
  ],
  exports: [PrismaService, ConfigService],
})
class TestInfrastructureModule {}

describe('NotificationsModule and recovery HTTP boundaries', () => {
  let app: INestApplication;
  let token: string;
  const id = 'c5ba98bd-0ab4-4658-af11-83dad186251b';
  const userId = '7a6d4551-94a7-4434-9c92-c169726399a7';
  const mock = () => jest.fn<(...args: any[]) => Promise<any>>().mockResolvedValue(undefined);
  const notifications = {
    listMine: mock().mockResolvedValue({ items: [], total: 0, unreadCount: 0 }),
    read: mock(),
    reminderOverview: mock(),
    remind: mock().mockResolvedValue({ status: 'PENDING' }),
  };
  const recovery = {
    request: mock().mockResolvedValue({
      message: 'If a verified account exists',
      resendAvailableAt: new Date(),
    }),
    reset: mock(),
  };
  beforeAll(async () => {
    const moduleRef = await Test.createTestingModule({
      imports: [TestInfrastructureModule, NotificationsModule],
    })
      .overrideProvider(NotificationWorkerService)
      .useValue({})
      .overrideProvider(NotificationsService)
      .useValue(notifications)
      .overrideProvider(PasswordResetService)
      .useValue(recovery)
      .overrideProvider(OtpService)
      .useValue({})
      .overrideProvider(UsersService)
      .useValue({
        findActiveSessionUser: mock().mockResolvedValue({
          id: userId,
          sessionId: 'session-id',
          email: 'test@example.com',
          role: 'USER',
        }),
      })
      .compile();
    app = moduleRef.createNestApplication();
    app.useGlobalPipes(
      new ValidationPipe({ transform: true, whitelist: true, forbidNonWhitelisted: true }),
    );
    await app.init();
    token = await new JwtService().signAsync(
      { sub: userId, sid: 'session-id', tokenType: 'access' },
      { secret, issuer: JWT_ISSUER, audience: JWT_ACCESS_AUDIENCE, expiresIn: '5m' },
    );
  });
  beforeEach(() => jest.clearAllMocks());
  afterAll(async () => {
    if (app) await app.close();
  });
  it.each(['/notifications', `/contracts/${id}/reminders`, `/appendices/${id}/reminders`])(
    'blocks anonymous GET %s using the real JWT guard',
    async (path) => {
      await request(app.getHttpServer()).get(path).expect(401);
      expect(notifications.listMine).not.toHaveBeenCalled();
      expect(notifications.reminderOverview).not.toHaveBeenCalled();
    },
  );
  it.each([`/signers/${id}/remind`, `/notifications/${id}/read`, '/notifications/read-all'])(
    'blocks anonymous POST %s',
    async (path) => {
      await request(app.getHttpServer()).post(path).expect(401);
      expect(notifications.remind).not.toHaveBeenCalled();
      expect(notifications.read).not.toHaveBeenCalled();
    },
  );
  it('scopes authenticated inbox data to the validated identity', async () => {
    await request(app.getHttpServer())
      .get('/notifications?page=2&limit=10')
      .set('Authorization', `Bearer ${token}`)
      .expect(200);
    expect(notifications.listMine).toHaveBeenCalledWith(userId, 2, 10);
  });
  it('rejects arbitrary owner IDs in query strings and negative pagination', async () => {
    await request(app.getHttpServer())
      .get('/notifications?page=-1')
      .set('Authorization', `Bearer ${token}`)
      .expect(400);
    await request(app.getHttpServer())
      .get(`/notifications?userId=${id}`)
      .set('Authorization', `Bearer ${token}`)
      .expect(400);
  });
  it('passes the authenticated owner to manual reminders and returns queued, not delivered', async () => {
    await request(app.getHttpServer())
      .post(`/signers/${id}/remind`)
      .set('Authorization', `Bearer ${token}`)
      .expect(202);
    expect(notifications.remind).toHaveBeenCalledWith(id, userId);
  });
  it('accepts recovery requests without a session and normalizes the email', async () => {
    await request(app.getHttpServer())
      .post('/auth/forgot-password')
      .send({ email: '  TEST@Example.com  ' })
      .expect(200);
    expect(recovery.request).toHaveBeenCalledWith(
      expect.objectContaining({ email: 'test@example.com' }),
      expect.any(String),
    );
  });
  it('rejects short recovery passwords before calling business logic', async () => {
    await request(app.getHttpServer())
      .post('/auth/reset-password')
      .send({ token: 'T'.repeat(43), newPassword: 'short' })
      .expect(400);
    expect(recovery.reset).not.toHaveBeenCalled();
  });
  it('does not create a new session when a valid reset is submitted', async () => {
    await request(app.getHttpServer())
      .post('/auth/reset-password')
      .send({ token: 'T'.repeat(43), newPassword: 'valid-new-password' })
      .expect(204);
    expect(recovery.reset).toHaveBeenCalled();
  });
});
