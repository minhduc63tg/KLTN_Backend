import { Module } from '@nestjs/common';
import { PassportModule } from '@nestjs/passport';
import { BlockchainModule } from '../../blockchain/blockchain.module.js';
import { JwtAuthGuard } from '../../common/guards/jwt-auth.guard.js';
import { DigitalSignatureModule } from '../digital-signature/digital-signature.module.js';
import { HashingModule } from '../hashing/hashing.module.js';
import { PublicVerificationController, QrController } from './qr.controller.js';
import { QrService } from './qr.service.js';

@Module({
  imports: [
    PassportModule.register({ defaultStrategy: 'jwt' }),
    BlockchainModule,
    HashingModule,
    DigitalSignatureModule,
  ],
  controllers: [QrController, PublicVerificationController],
  providers: [QrService, JwtAuthGuard],
})
export class QrModule {}
