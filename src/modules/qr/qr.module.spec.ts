import { Global, Injectable, Module, ValidationPipe, type INestApplication } from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import { JwtService } from '@nestjs/jwt';
import { PassportStrategy } from '@nestjs/passport';
import { Test } from '@nestjs/testing';
import { jest } from '@jest/globals';
import { ExtractJwt, Strategy } from 'passport-jwt';
import request from 'supertest';
import { BlockchainService } from '../../blockchain/blockchain.service.js';
import { PrismaService } from '../../database/prisma.service.js';
import { QrTarget } from './dto/qr-publication.dto.js';
import { QrModule } from './qr.module.js';
import { QrService } from './qr.service.js';

@Global()
@Module({
  providers: [
    { provide: PrismaService, useValue: {} },
    { provide: ConfigService, useValue: { get: (_key: string, fallback?: unknown) => fallback } },
  ],
  exports: [PrismaService, ConfigService],
})
class TestInfrastructure {}
const secret = 'qr-http-test-only-secret';
@Injectable()
class TestJwtStrategy extends PassportStrategy(Strategy) {
  constructor() {
    super({ jwtFromRequest: ExtractJwt.fromAuthHeaderAsBearerToken(), secretOrKey: secret });
  }
  validate(payload: { sub: string }) {
    return { id: payload.sub, role: 'USER' };
  }
}

describe('QR HTTP ownership boundary and request validation', () => {
  const id = '723c9c97-c97d-4b8f-8a38-9d9365b21bc7';
  const owner = '99531505-b049-4b54-b4b8-92e51f8d19a3';
  const qr = {
    getPublication: jest.fn(),
    rotateCode: jest.fn(),
    revokeCode: jest.fn(),
    verifyCode: jest.fn(),
    verifyCodeFile: jest.fn(),
  };
  let app: INestApplication;
  let token: string;
  beforeAll(async () => {
    const module = await Test.createTestingModule({
      imports: [TestInfrastructure, QrModule],
      providers: [TestJwtStrategy],
    })
      .overrideProvider(BlockchainService)
      .useValue({ isConfigured: () => false })
      .overrideProvider(QrService)
      .useValue(qr)
      .compile();
    app = module.createNestApplication();
    app.useGlobalPipes(
      new ValidationPipe({ transform: true, whitelist: true, forbidNonWhitelisted: true }),
    );
    await app.init();
    token = await new JwtService({ secret }).signAsync({ sub: owner });
  });
  beforeEach(() => {
    jest.clearAllMocks();
    for (const method of Object.values(qr)) method.mockResolvedValue({ status: 'ACTIVE' });
  });
  afterAll(async () => {
    await app?.close();
  });

  it.each(Object.values(QrTarget))('requires JWT for managing %s', async (target) => {
    await request(app.getHttpServer()).get(`/qr/${target}/${id}`).expect(401);
    for (const action of ['rotate', 'revoke'])
      await request(app.getHttpServer())
        .post(`/qr/${target}/${id}/${action}`)
        .send({ expectedRevision: 1 })
        .expect(401);
    expect(qr.getPublication).not.toHaveBeenCalled();
    expect(qr.rotateCode).not.toHaveBeenCalled();
    expect(qr.revokeCode).not.toHaveBeenCalled();
  });

  it.each(Object.values(QrTarget))(
    'scopes %s reads to the JWT identity without creating a code',
    async (target) => {
      const result = await request(app.getHttpServer())
        .get(`/qr/${target}/${id}`)
        .set('Authorization', `Bearer ${token}`)
        .expect(200);
      expect(qr.getPublication).toHaveBeenCalledWith(target, id, owner);
      expect(result.headers['cache-control']).toBe('no-store');
    },
  );

  it.each(['rotate', 'revoke'] as const)(
    'passes the displayed revision for explicit %s',
    async (action) => {
      await request(app.getHttpServer())
        .post(`/qr/final-artifact/${id}/${action}`)
        .set('Authorization', `Bearer ${token}`)
        .send({ expectedRevision: 3 })
        .expect(200);
      expect(action === 'rotate' ? qr.rotateCode : qr.revokeCode).toHaveBeenCalledWith(
        QrTarget.FINAL_ARTIFACT,
        id,
        owner,
        3,
      );
    },
  );

  it.each([
    {},
    { expectedRevision: 0 },
    { expectedRevision: 1.5 },
    { expectedRevision: '1' },
    { expectedRevision: 1, ownerId: 'injected' },
  ])('rejects invalid/stale-action input %j', async (body) => {
    await request(app.getHttpServer())
      .post(`/qr/contract-version/${id}/revoke`)
      .set('Authorization', `Bearer ${token}`)
      .send(body)
      .expect(400);
    expect(qr.revokeCode).not.toHaveBeenCalled();
  });

  it('rejects unknown targets, invalid document IDs and invalid JWTs', async () => {
    for (const path of [`/qr/unknown/${id}`, '/qr/appendix/not-a-uuid'])
      await request(app.getHttpServer())
        .get(path)
        .set('Authorization', `Bearer ${token}`)
        .expect(400);
    await request(app.getHttpServer())
      .get(`/qr/appendix/${id}`)
      .set('Authorization', 'Bearer invalid')
      .expect(401);
    expect(qr.getPublication).not.toHaveBeenCalled();
  });

  it('keeps public verification anonymous but prevents HTTP result caching', async () => {
    const code = 'A'.repeat(43);
    const stored = await request(app.getHttpServer())
      .get(`/public/verification/${code}`)
      .expect(200);
    const uploaded = await request(app.getHttpServer())
      .post(`/public/verification/${code}/file`)
      .attach('file', Buffer.from('%PDF-1.7'), 'document.pdf')
      .expect(200);
    expect(stored.headers['cache-control']).toBe('no-store');
    expect(uploaded.headers['cache-control']).toBe('no-store');
    expect(qr.verifyCodeFile).toHaveBeenCalledWith(code, expect.any(Buffer));
  });
});
