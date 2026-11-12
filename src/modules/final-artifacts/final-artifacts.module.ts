import { Module } from '@nestjs/common';
import { PassportModule } from '@nestjs/passport';
import { JwtAuthGuard } from '../../common/guards/jwt-auth.guard.js';
import { DigitalSignatureModule } from '../digital-signature/digital-signature.module.js';
import { HashingModule } from '../hashing/hashing.module.js';
import { UsersModule } from '../users/users.module.js';
import { FinalArtifactsController } from './final-artifacts.controller.js';
import { FinalArtifactsService } from './final-artifacts.service.js';
import { FinalPdfService } from './final-pdf.service.js';
import { PadesSigningService } from './pades-signing.service.js';

@Module({
  imports: [
    PassportModule.register({ defaultStrategy: 'jwt' }),
    HashingModule,
    UsersModule,
    DigitalSignatureModule,
  ],
  controllers: [FinalArtifactsController],
  providers: [FinalArtifactsService, FinalPdfService, PadesSigningService, JwtAuthGuard],
  exports: [FinalArtifactsService, PadesSigningService],
})
export class FinalArtifactsModule {}
