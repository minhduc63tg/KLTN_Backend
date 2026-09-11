import { Module } from '@nestjs/common';
import { PassportModule } from '@nestjs/passport';
import { JwtAuthGuard } from '../../common/guards/jwt-auth.guard.js';
import { PartnersModule } from '../partners/partners.module.js';
import { UsersModule } from '../users/users.module.js';
import { HashingModule } from '../hashing/hashing.module.js';
import { ContractsController } from './contracts.controller.js';
import { ContractsService } from './contracts.service.js';

@Module({
  imports: [
    PassportModule.register({ defaultStrategy: 'jwt' }),
    PartnersModule,
    UsersModule,
    HashingModule,
  ],
  controllers: [ContractsController],
  providers: [ContractsService, JwtAuthGuard],
  exports: [ContractsService],
})
export class ContractsModule {}
