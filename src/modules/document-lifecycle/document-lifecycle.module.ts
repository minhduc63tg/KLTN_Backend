import { Module } from '@nestjs/common';
import { PassportModule } from '@nestjs/passport';
import { JwtAuthGuard } from '../../common/guards/jwt-auth.guard.js';
import { DocumentLifecycleController } from './document-lifecycle.controller.js';
import { DocumentLifecycleService } from './document-lifecycle.service.js';

@Module({
  imports: [PassportModule.register({ defaultStrategy: 'jwt' })],
  controllers: [DocumentLifecycleController],
  providers: [DocumentLifecycleService, JwtAuthGuard],
})
export class DocumentLifecycleModule {}
