import { Global, Injectable, Module, ValidationPipe, type INestApplication } from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import { JwtService } from '@nestjs/jwt';
import { PassportStrategy } from '@nestjs/passport';
import { Test } from '@nestjs/testing';
import { jest } from '@jest/globals';
import { ExtractJwt, Strategy } from 'passport-jwt';
import request from 'supertest';
import { PrismaService } from '../database/prisma.service.js';
import { BlockchainModule } from './blockchain.module.js';
import { BlockchainService } from './blockchain.service.js';
import { AnchorOperationsService } from './anchor-operations.service.js';

@Global()
@Module({
  providers: [
    { provide: PrismaService, useValue: {} },
    { provide: ConfigService, useValue: { get: () => undefined } },
  ],
  exports: [PrismaService, ConfigService],
})
class TestGlobals {}

const secret = 'blockchain-operations-http-test-only-secret';
@Injectable()
class TestJwtStrategy extends PassportStrategy(Strategy) {
  constructor() {
    super({ jwtFromRequest: ExtractJwt.fromAuthHeaderAsBearerToken(), secretOrKey: secret });
  }
  validate(payload: { sub: string; role: string }) {
    return { id: payload.sub, role: payload.role };
  }
}

describe('Blockchain operations HTTP authorization and module dependencies', () => {
  const id = '701f95e8-ec23-4e43-88ef-b0c0183ba651';
  const list = jest.fn();
  const act = jest.fn();
  let app: INestApplication;
  let admin: string;
  let user: string;
  beforeAll(async () => {
    const module = await Test.createTestingModule({
      imports: [TestGlobals, BlockchainModule],
      providers: [TestJwtStrategy],
    })
      .overrideProvider(BlockchainService)
      .useValue({ isConfigured: () => false })
      .overrideProvider(AnchorOperationsService)
      .useValue({ list, act })
      .compile();
    app = module.createNestApplication();
    app.useGlobalPipes(
      new ValidationPipe({ transform: true, whitelist: true, forbidNonWhitelisted: true }),
    );
    await app.init();
    const jwt = new JwtService({ secret });
    admin = await jwt.signAsync({ sub: id, role: 'ADMIN' });
    user = await jwt.signAsync({ sub: id, role: 'USER' });
  });
  beforeEach(() => {
    jest.clearAllMocks();
    list.mockResolvedValue({ data: [] });
    act.mockResolvedValue({});
  });
  afterAll(async () => {
    await app?.close();
  });

  it.each(['', `/${id}/check`, `/${id}/rebroadcast`])(
    'denies anonymous access to operations%s',
    async (suffix) => {
      const test = suffix
        ? request(app.getHttpServer()).post(`/blockchain/operations${suffix}`)
        : request(app.getHttpServer()).get('/blockchain/operations');
      await test.expect(401);
      expect(list).not.toHaveBeenCalled();
      expect(act).not.toHaveBeenCalled();
    },
  );
  it.each(['', `/${id}/check`, `/${id}/rebroadcast`])(
    'denies ordinary users access to operations%s',
    async (suffix) => {
      const test = suffix
        ? request(app.getHttpServer()).post(`/blockchain/operations${suffix}`)
        : request(app.getHttpServer()).get('/blockchain/operations');
      await test.set('Authorization', `Bearer ${user}`).expect(403);
      expect(list).not.toHaveBeenCalled();
      expect(act).not.toHaveBeenCalled();
    },
  );
  it('validates filters and transforms pagination for admins', async () => {
    await request(app.getHttpServer())
      .get('/blockchain/operations?page=2&view=ALL&status=SUBMITTED')
      .set('Authorization', `Bearer ${admin}`)
      .expect(200);
    expect(list).toHaveBeenCalledWith(
      expect.objectContaining({
        page: 2,
        limit: 20,
        view: 'ALL',
        status: 'SUBMITTED',
        deployment: 'CURRENT',
      }),
    );
  });
  it.each(['status=OTHER', 'limit=500', 'page=0', 'deployment=BAD', 'force=true'])(
    'rejects invalid query: %s',
    async (query) => {
      await request(app.getHttpServer())
        .get(`/blockchain/operations?${query}`)
        .set('Authorization', `Bearer ${admin}`)
        .expect(400);
      expect(list).not.toHaveBeenCalled();
    },
  );
  it('passes the authenticated actor and safe action to the operations service', async () => {
    await request(app.getHttpServer())
      .post(`/blockchain/operations/${id}/check`)
      .set('Authorization', `Bearer ${admin}`)
      .expect(200);
    expect(act).toHaveBeenCalledWith(id, id);
    await request(app.getHttpServer())
      .post(`/blockchain/operations/${id}/rebroadcast`)
      .set('Authorization', `Bearer ${admin}`)
      .expect(200);
    expect(act).toHaveBeenLastCalledWith(id, id, true);
  });
});
