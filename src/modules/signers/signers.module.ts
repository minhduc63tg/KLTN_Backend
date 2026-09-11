import { Module } from '@nestjs/common';
import { JwtModule } from '@nestjs/jwt';
import { PassportModule } from '@nestjs/passport';
import { JwtAuthGuard } from '../../common/guards/jwt-auth.guard.js';
import {
  AppendixSignersController,
  ContractSignersController,
  GuestSigningController,
  SignersController,
  SigningManagementController,
} from './signers.controller.js';
import { SignersService } from './signers.service.js';
import { UsersModule } from '../users/users.module.js';
import { AuthModule } from '../auth/auth.module.js';

@Module({
  imports: [
    PassportModule.register({ defaultStrategy: 'jwt' }),
    JwtModule.register({}),
    UsersModule,
    AuthModule,
  ],
  controllers: [
    ContractSignersController,
    AppendixSignersController,
    SigningManagementController,
    SignersController,
    GuestSigningController,
  ],
  providers: [SignersService, JwtAuthGuard],
  exports: [SignersService],
})
export class SignersModule {}
