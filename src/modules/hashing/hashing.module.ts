import { Module } from '@nestjs/common';
import { PassportModule } from '@nestjs/passport';
import { JwtAuthGuard } from '../../common/guards/jwt-auth.guard.js';
import { HashingController } from './hashing.controller.js';
import { HashingService } from './hashing.service.js';

@Module({
  imports: [PassportModule.register({ defaultStrategy: 'jwt' })],
  controllers: [HashingController],
  providers: [HashingService, JwtAuthGuard],
  exports: [HashingService],
})
export class HashingModule {}
