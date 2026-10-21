import { Body, Controller, HttpCode, HttpStatus, Post, Req } from '@nestjs/common';
import { ApiNoContentResponse, ApiOkResponse, ApiOperation, ApiTags } from '@nestjs/swagger';
import type { Request } from 'express';
import {
  ForgotPasswordDto,
  PasswordResetRequestedDto,
  ResetPasswordDto,
} from './dto/password-reset.dto.js';
import { PasswordResetService } from './password-reset.service.js';

@ApiTags('authentication')
@Controller('auth')
export class PasswordResetController {
  constructor(private readonly recovery: PasswordResetService) {}

  @Post('forgot-password')
  @HttpCode(HttpStatus.OK)
  @ApiOperation({
    summary: 'Request a single-use recovery link (generic account-independent response)',
  })
  @ApiOkResponse({ type: PasswordResetRequestedDto })
  request(@Body() dto: ForgotPasswordDto, @Req() req: Request): Promise<PasswordResetRequestedDto> {
    return this.recovery.request(dto, req.ip ?? req.socket.remoteAddress ?? 'unknown');
  }

  @Post('reset-password')
  @HttpCode(HttpStatus.NO_CONTENT)
  @ApiOperation({ summary: 'Consume a recovery link, change password and revoke all sessions' })
  @ApiNoContentResponse()
  reset(@Body() dto: ResetPasswordDto, @Req() req: Request): Promise<void> {
    return this.recovery.reset(dto, req.ip ?? req.socket.remoteAddress ?? 'unknown');
  }
}
