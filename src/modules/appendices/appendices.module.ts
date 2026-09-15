import { Module } from '@nestjs/common';
import { PassportModule } from '@nestjs/passport';
import { JwtAuthGuard } from '../../common/guards/jwt-auth.guard.js';
import { ContractsModule } from '../contracts/contracts.module.js';
import { HashingModule } from '../hashing/hashing.module.js';
import { UsersModule } from '../users/users.module.js';
import { AppendicesController } from './appendices.controller.js';
import { AppendicesService } from './appendices.service.js';
import { ContractAppendicesController } from './contract-appendices.controller.js';

@Module({
  imports: [
    PassportModule.register({ defaultStrategy: 'jwt' }),
    ContractsModule,
    HashingModule,
    UsersModule,
  ],
  controllers: [ContractAppendicesController, AppendicesController],
  providers: [AppendicesService, JwtAuthGuard],
})
export class AppendicesModule {}
