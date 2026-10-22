import { Module } from '@nestjs/common';
import { JwtModule } from '@nestjs/jwt';
import { PassportModule } from '@nestjs/passport';
import { BlockchainModule } from '../../blockchain/blockchain.module.js';
import { JwtAuthGuard } from '../../common/guards/jwt-auth.guard.js';
import { AuthModule } from '../auth/auth.module.js';
import { HashingModule } from '../hashing/hashing.module.js';
import { UsersModule } from '../users/users.module.js';
import {
  GuestDocumentDeliveryController,
  GuestDocumentGuard,
  GuestDocumentsController,
} from './guest-documents.controller.js';
import { GuestDocumentsService } from './guest-documents.service.js';

@Module({
  imports: [
    AuthModule,
    JwtModule.register({}),
    PassportModule.register({ defaultStrategy: 'jwt' }),
    UsersModule,
    HashingModule,
    BlockchainModule,
  ],
  providers: [GuestDocumentsService, GuestDocumentGuard, JwtAuthGuard],
  controllers: [GuestDocumentsController, GuestDocumentDeliveryController],
  exports: [GuestDocumentsService],
})
export class GuestDocumentsModule {}
