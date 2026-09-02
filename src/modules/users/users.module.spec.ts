import { Global, Module } from '@nestjs/common';
import { Test } from '@nestjs/testing';
import { PrismaService } from '../../database/prisma.service.js';
import { UsersModule } from './users.module.js';

@Global()
@Module({
  providers: [{ provide: PrismaService, useValue: {} }],
  exports: [PrismaService],
})
class TestPrismaModule {}

describe('UsersModule', () => {
  it('resolves Passport guard dependencies in its module scope', async () => {
    const moduleRef = await Test.createTestingModule({
      imports: [TestPrismaModule, UsersModule],
    }).compile();

    await moduleRef.close();
  });
});
