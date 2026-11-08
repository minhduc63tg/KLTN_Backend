import {
  Body,
  Controller,
  Delete,
  Get,
  HttpCode,
  HttpStatus,
  Post,
  Query,
  UseGuards,
} from '@nestjs/common';
import { ApiBearerAuth, ApiOperation, ApiTags } from '@nestjs/swagger';
import { CurrentUser } from '../../common/decorators/current-user.decorator.js';
import { JwtAuthGuard } from '../../common/guards/jwt-auth.guard.js';
import type { AuthenticatedUser } from '../../common/types/authenticated-user.type.js';
import { AiChatService } from './ai-chat.service.js';
import {
  AiChatThreadQueryDto,
  AskAiChatDto,
  type AiChatAnswerResponseDto,
  type AiChatThreadResponseDto,
} from './dto/ai-chat.dto.js';

@ApiTags('ai-chat')
@ApiBearerAuth()
@UseGuards(JwtAuthGuard)
@Controller('ai/chat')
export class AiChatController {
  constructor(private readonly chatService: AiChatService) {}

  @Get('thread')
  @ApiOperation({ summary: "Read the caller's stored AI conversation about one document" })
  getThread(
    @CurrentUser() user: AuthenticatedUser,
    @Query() query: AiChatThreadQueryDto,
  ): Promise<AiChatThreadResponseDto> {
    return this.chatService.getThread(user.id, query);
  }

  @Post('messages')
  @HttpCode(HttpStatus.OK)
  @ApiOperation({ summary: 'Ask the AI a question about one contract version or appendix' })
  ask(
    @CurrentUser() user: AuthenticatedUser,
    @Body() dto: AskAiChatDto,
  ): Promise<AiChatAnswerResponseDto> {
    return this.chatService.ask(user.id, dto, dto.content);
  }

  @Delete('thread')
  @HttpCode(HttpStatus.NO_CONTENT)
  @ApiOperation({ summary: "Delete the caller's stored AI conversation about one document" })
  async clearThread(
    @CurrentUser() user: AuthenticatedUser,
    @Query() query: AiChatThreadQueryDto,
  ): Promise<void> {
    await this.chatService.clearThread(user.id, query);
  }
}
