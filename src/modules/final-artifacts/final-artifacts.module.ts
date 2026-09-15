import { Module } from '@nestjs/common';
import { PassportModule } from '@nestjs/passport';
import { JwtAuthGuard } from '../../common/guards/jwt-auth.guard.js';
import { HashingModule } from '../hashing/hashing.module.js';
import { UsersModule } from '../users/users.module.js';
import { FinalArtifactsController } from './final-artifacts.controller.js';
import { FinalArtifactsService } from './final-artifacts.service.js';
import { FinalPdfService } from './final-pdf.service.js';

@Module({
  imports: [PassportModule.register({ defaultStrategy: 'jwt' }), HashingModule, UsersModule],
  controllers: [FinalArtifactsController],
  providers: [FinalArtifactsService, FinalPdfService, JwtAuthGuard],
  exports: [FinalArtifactsService],
})
export class FinalArtifactsModule {}
