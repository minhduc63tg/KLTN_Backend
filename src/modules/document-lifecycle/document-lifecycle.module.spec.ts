import { Global, Injectable, Module, ValidationPipe, type INestApplication } from '@nestjs/common';
import { JwtService } from '@nestjs/jwt';
import { PassportStrategy } from '@nestjs/passport';
import { Test } from '@nestjs/testing';
import { jest } from '@jest/globals';
import { ExtractJwt, Strategy } from 'passport-jwt';
import request from 'supertest';
import { JwtAuthGuard } from '../../common/guards/jwt-auth.guard.js';
import { PrismaService } from '../../database/prisma.service.js';
import { DocumentLifecycleController } from './document-lifecycle.controller.js';
import { DocumentLifecycleModule } from './document-lifecycle.module.js';
import { DocumentLifecycleService } from './document-lifecycle.service.js';

@Global()
@Module({
  providers: [{ provide: PrismaService, useValue: {} }],
  exports: [PrismaService],
})
class TestPrismaModule {}

describe('DocumentLifecycleModule dependency graph', () => {
  it('resolves Passport guard dependencies in the feature module scope', async () => {
    const moduleRef = await Test.createTestingModule({
      imports: [TestPrismaModule, DocumentLifecycleModule],
    }).compile();
    try {
      expect(moduleRef.get(DocumentLifecycleController)).toBeInstanceOf(
        DocumentLifecycleController,
      );
      expect(moduleRef.get(DocumentLifecycleService)).toBeInstanceOf(DocumentLifecycleService);
      expect(moduleRef.get(JwtAuthGuard)).toBeInstanceOf(JwtAuthGuard);
    } finally {
      await moduleRef.close();
    }
  });
});

// Test-only JWT validation: use the real guard without real sessions, secrets or database access.
const testSecret = 'document-lifecycle-http-test-only-secret';
@Injectable()
class TestJwtStrategy extends PassportStrategy(Strategy) {
  constructor() {
    super({ jwtFromRequest: ExtractJwt.fromAuthHeaderAsBearerToken(), secretOrKey: testSecret });
  }
  validate(payload: { sub: string }): { id: string } {
    return { id: payload.sub };
  }
}

describe('DocumentLifecycleModule HTTP authentication', () => {
  const documentId = 'c5ba98bd-0ab4-4658-af11-83dad186251b';
  const userId = '7a6d4551-94a7-4434-9c92-c169726399a7';
  const cancel = jest.fn<(...args: unknown[]) => Promise<void>>().mockResolvedValue(undefined);
  const archive = jest.fn<(...args: unknown[]) => Promise<void>>().mockResolvedValue(undefined);
  let app: INestApplication;
  let token: string;

  beforeAll(async () => {
    const moduleRef = await Test.createTestingModule({
      imports: [TestPrismaModule, DocumentLifecycleModule],
      providers: [TestJwtStrategy],
    })
      .overrideProvider(DocumentLifecycleService)
      .useValue({ cancel, archive })
      .compile();
    app = moduleRef.createNestApplication();
    app.useGlobalPipes(
      new ValidationPipe({ transform: true, whitelist: true, forbidNonWhitelisted: true }),
    );
    await app.init();
    token = await new JwtService({ secret: testSecret }).signAsync(
      { sub: userId },
      { expiresIn: '5m' },
    );
  });
  beforeEach(() => {
    jest.clearAllMocks();
  });
  afterAll(async () => {
    if (app) await app.close();
  });

  it.each([
    `contracts/${documentId}/signing/cancel`,
    `appendices/${documentId}/signing/cancel`,
    `contracts/${documentId}/archive`,
    `appendices/${documentId}/archive`,
    `contracts/${documentId}/unarchive`,
    `appendices/${documentId}/unarchive`,
  ])('rejects anonymous POST /%s before changing any document', async (path) => {
    await request(app.getHttpServer())
      .post(`/${path}`)
      .send({ reason: 'Changed plans' })
      .expect(401);
    expect(cancel).not.toHaveBeenCalled();
    expect(archive).not.toHaveBeenCalled();
  });

  it('rejects an invalid JWT without executing business operations', async () => {
    await request(app.getHttpServer())
      .post(`/contracts/${documentId}/archive`)
      .set('Authorization', 'Bearer invalid-token')
      .expect(401);
    expect(archive).not.toHaveBeenCalled();
  });
  it('passes the authenticated identity and validated reason to cancellation', async () => {
    await request(app.getHttpServer())
      .post(`/contracts/${documentId}/signing/cancel`)
      .set('Authorization', `Bearer ${token}`)
      .send({ reason: '  Changed plans  ' })
      .expect(204);
    expect(cancel).toHaveBeenCalledWith('contract', documentId, userId, 'Changed plans');
  });
  it('passes the authenticated identity to restoring an appendix', async () => {
    await request(app.getHttpServer())
      .post(`/appendices/${documentId}/unarchive`)
      .set('Authorization', `Bearer ${token}`)
      .expect(204);
    expect(archive).toHaveBeenCalledWith('appendix', documentId, userId, true);
  });
  it('rejects a blank cancellation reason even with a valid JWT', async () => {
    await request(app.getHttpServer())
      .post(`/contracts/${documentId}/signing/cancel`)
      .set('Authorization', `Bearer ${token}`)
      .send({ reason: '   ' })
      .expect(400);
    expect(cancel).not.toHaveBeenCalled();
  });
});
