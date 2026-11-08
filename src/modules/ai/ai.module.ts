import { Module } from '@nestjs/common';
import { PassportModule } from '@nestjs/passport';
import { JwtAuthGuard } from '../../common/guards/jwt-auth.guard.js';
import { AuthModule } from '../auth/auth.module.js';
import { HashingModule } from '../hashing/hashing.module.js';
import { UsersModule } from '../users/users.module.js';
import { AiChatController } from './ai-chat.controller.js';
import { AiChatService } from './ai-chat.service.js';
import { AiExtractionService } from './ai-extraction.service.js';
import { AiController } from './ai.controller.js';
import { GeminiProvider } from './gemini.provider.js';

@Module({
  imports: [
    PassportModule.register({ defaultStrategy: 'jwt' }),
    AuthModule,
    HashingModule,
    UsersModule,
  ],
  controllers: [AiController, AiChatController],
  providers: [AiExtractionService, AiChatService, GeminiProvider, JwtAuthGuard],
  exports: [AiExtractionService],
})
export class AiModule {}
