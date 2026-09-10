import { Module } from '@nestjs/common';
import { PassportModule } from '@nestjs/passport';
import { JwtAuthGuard } from '../../common/guards/jwt-auth.guard.js';
import { RolesGuard } from '../../common/guards/roles.guard.js';
import { UsersController } from './users.controller.js';
import { UsersService } from './users.service.js';
import { CloudinaryService } from './cloudinary.service.js';

@Module({
  imports: [PassportModule.register({ defaultStrategy: 'jwt' })],
  controllers: [UsersController],
  providers: [UsersService, CloudinaryService, JwtAuthGuard, RolesGuard],
  exports: [UsersService, CloudinaryService],
})
export class UsersModule {}
