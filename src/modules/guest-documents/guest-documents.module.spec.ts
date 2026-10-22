import {
  Global,
  Module,
  UnauthorizedException,
  ValidationPipe,
  type INestApplication,
} from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import { JwtService } from '@nestjs/jwt';
import { Test } from '@nestjs/testing';
import { jest } from '@jest/globals';
import request from 'supertest';
import { PrismaService } from '../../database/prisma.service.js';
import { UsersService } from '../users/users.service.js';
import { JWT_ACCESS_AUDIENCE, JWT_ISSUER } from '../auth/types/jwt-payload.type.js';
import { GuestDocumentsModule } from './guest-documents.module.js';
import { GuestDocumentsService } from './guest-documents.service.js';

const secret = 'receipt-module-test-only-secret';
const settings: Record<string, unknown> = {
  JWT_ACCESS_SECRET: secret,
  JWT_REFRESH_SECRET: 'test-only-refresh',
  JWT_ACCESS_EXPIRES_IN: '15m',
  JWT_REFRESH_EXPIRES_IN: '30d',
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
class TestInfrastructure {}

describe('Guest final-document HTTP boundaries', () => {
  const id = 'c5ba98bd-0ab4-4658-af11-83dad186251b';
  const artifactId = '723c9c97-c97d-4b8f-8a38-9d9365b21bc7';
  const userId = '99531505-b049-4b54-b4b8-92e51f8d19a3';
  const row = { artifactId };
  const mock = () => jest.fn<(...args: any[]) => Promise<any>>();
  const documents = {
    requestOtp: mock(),
    verifyOtp: mock(),
    queueByOwner: mock(),
    download: mock(),
    verify: mock(),
    metadata: jest.fn(),
    authorize: mock(),
  };
  let app: INestApplication;
  let ownerToken: string;
  beforeAll(async () => {
    const module = await Test.createTestingModule({
      imports: [TestInfrastructure, GuestDocumentsModule],
    })
      .overrideProvider(GuestDocumentsService)
      .useValue(documents)
      .overrideProvider(UsersService)
      .useValue({
        findActiveSessionUser: mock().mockResolvedValue({
          id: userId,
          sessionId: 'session-id',
          email: 'owner@example.com',
          role: 'USER',
        }),
      })
      .compile();
    app = module.createNestApplication();
    app.useGlobalPipes(
      new ValidationPipe({ transform: true, whitelist: true, forbidNonWhitelisted: true }),
    );
    await app.init();
    ownerToken = await new JwtService().signAsync(
      { sub: userId, sid: 'session-id', tokenType: 'access' },
      { secret, issuer: JWT_ISSUER, audience: JWT_ACCESS_AUDIENCE, expiresIn: '5m' },
    );
  });
  beforeEach(() => {
    jest.clearAllMocks();
    documents.authorize.mockImplementation(async (value: string, header: string) => {
      if (value !== id || header !== 'Bearer test-scoped-receipt')
        throw new UnauthorizedException();
      return row;
    });
    documents.metadata.mockReturnValue({ artifactId, documentCode: 'CTR-001' });
    documents.download.mockResolvedValue(Buffer.from('%PDF-1.7 canonical'));
    documents.verify.mockResolvedValue({ verified: true });
    documents.requestOtp.mockResolvedValue({ message: 'If valid, OTP was sent.' });
    documents.verifyOtp.mockResolvedValue({ accessToken: 'test-only-scoped-session' });
    documents.queueByOwner.mockResolvedValue({ queuedCount: 1 });
  });
  afterAll(async () => {
    await app?.close();
  });

  it.each(['', '/file', '/verification'])(
    'rejects anonymous and normal-account credentials for private receipt%s',
    async (suffix) => {
      for (const token of ['', ownerToken]) {
        const call = request(app.getHttpServer()).get(`/guest-documents/${id}${suffix}`);
        if (token) call.set('Authorization', `Bearer ${token}`);
        await call.expect(401);
      }
      expect(documents.metadata).not.toHaveBeenCalled();
      expect(documents.download).not.toHaveBeenCalled();
      expect(documents.verify).not.toHaveBeenCalled();
    },
  );
  it('authorizes before buffering uploaded verification files', async () => {
    await request(app.getHttpServer())
      .post(`/guest-documents/${id}/verification/file`)
      .attach('file', Buffer.from('%PDF-1.7'), 'final.pdf')
      .expect(401);
    expect(documents.verify).not.toHaveBeenCalled();
  });
  it('serves final-PDF bytes without redirecting to a storage URL and disables caching', async () => {
    const response = await request(app.getHttpServer())
      .get(`/guest-documents/${id}/file`)
      .set('Authorization', 'Bearer test-scoped-receipt')
      .expect(200);
    expect(response.headers['content-type']).toContain('application/pdf');
    expect(response.headers['cache-control']).toBe('no-store');
    expect(response.headers['content-disposition']).toContain(`final-signed-${artifactId}.pdf`);
    expect(response.headers.location).toBeUndefined();
  });
  it('uses the exact authorized receipt for metadata and verification', async () => {
    await request(app.getHttpServer())
      .get(`/guest-documents/${id}`)
      .set('Authorization', 'Bearer test-scoped-receipt')
      .expect(200);
    expect(documents.metadata).toHaveBeenCalledWith(row);
    await request(app.getHttpServer())
      .post(`/guest-documents/${id}/verification/file`)
      .set('Authorization', 'Bearer test-scoped-receipt')
      .attach('file', Buffer.from('%PDF-1.7'), 'final.pdf')
      .expect(200);
    expect(documents.verify).toHaveBeenCalledWith(row, expect.any(Buffer));
  });
  it.each([
    { otp: '123' },
    { otp: 123456 },
    { otp: 'abcdef' },
    { otp: '123456', email: 'attacker@example.com' },
  ])('validates the one-use receipt OTP payload %j', async (body) => {
    await request(app.getHttpServer())
      .post(`/guest-documents/${id}/otp/verify`)
      .send(body)
      .expect(400);
    expect(documents.verifyOtp).not.toHaveBeenCalled();
  });
  it('allows OTP requests but never takes a recipient email from the caller', async () => {
    await request(app.getHttpServer())
      .post(`/guest-documents/${id}/otp/request`)
      .send({ email: 'attacker@example.com' })
      .expect(200);
    expect(documents.requestOtp).toHaveBeenCalledWith(id, expect.any(String));
    await request(app.getHttpServer())
      .post(`/guest-documents/${id}/otp/verify`)
      .send({ otp: '123456' })
      .expect(200);
    expect(documents.verifyOtp).toHaveBeenCalledWith(id, '123456', expect.any(String));
  });
  it('keeps manual email delivery owner-authenticated and does not accept guest sessions as account login', async () => {
    await request(app.getHttpServer())
      .post(`/final-artifacts/${artifactId}/guest-delivery`)
      .expect(401);
    await request(app.getHttpServer())
      .post(`/final-artifacts/${artifactId}/guest-delivery`)
      .set('Authorization', 'Bearer test-scoped-receipt')
      .expect(401);
    await request(app.getHttpServer())
      .post(`/final-artifacts/${artifactId}/guest-delivery`)
      .set('Authorization', `Bearer ${ownerToken}`)
      .expect(202);
    expect(documents.queueByOwner).toHaveBeenCalledTimes(1);
    expect(documents.queueByOwner).toHaveBeenCalledWith(artifactId, userId);
  });
});
