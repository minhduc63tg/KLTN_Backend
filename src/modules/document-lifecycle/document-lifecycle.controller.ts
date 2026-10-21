import { Body, Controller, HttpCode, Param, ParseUUIDPipe, Post, UseGuards } from '@nestjs/common';
import { ApiBearerAuth, ApiNoContentResponse, ApiOperation, ApiTags } from '@nestjs/swagger';
import { CurrentUser } from '../../common/decorators/current-user.decorator.js';
import { JwtAuthGuard } from '../../common/guards/jwt-auth.guard.js';
import type { AuthenticatedUser } from '../../common/types/authenticated-user.type.js';
import { DocumentLifecycleService } from './document-lifecycle.service.js';
import { SigningDecisionDto } from './dto/lifecycle-action.dto.js';

@ApiTags('document lifecycle')
@ApiBearerAuth()
@UseGuards(JwtAuthGuard)
@Controller()
export class DocumentLifecycleController {
  constructor(private readonly lifecycle: DocumentLifecycleService) {}
  @Post('contracts/:id/signing/cancel')
  @HttpCode(204)
  @ApiNoContentResponse()
  @ApiOperation({
    summary: 'Cancel an incomplete signing request; retain existing signature evidence',
  })
  cancelContract(
    @Param('id', new ParseUUIDPipe()) id: string,
    @CurrentUser() user: AuthenticatedUser,
    @Body() dto: SigningDecisionDto,
  ) {
    return this.lifecycle.cancel('contract', id, user.id, dto.reason);
  }
  @Post('appendices/:id/signing/cancel')
  @HttpCode(204)
  @ApiNoContentResponse()
  cancelAppendix(
    @Param('id', new ParseUUIDPipe()) id: string,
    @CurrentUser() user: AuthenticatedUser,
    @Body() dto: SigningDecisionDto,
  ) {
    return this.lifecycle.cancel('appendix', id, user.id, dto.reason);
  }
  @Post('contracts/:id/archive')
  @HttpCode(204)
  @ApiNoContentResponse()
  archiveContract(
    @Param('id', new ParseUUIDPipe()) id: string,
    @CurrentUser() user: AuthenticatedUser,
  ) {
    return this.lifecycle.archive('contract', id, user.id);
  }
  @Post('appendices/:id/archive')
  @HttpCode(204)
  @ApiNoContentResponse()
  archiveAppendix(
    @Param('id', new ParseUUIDPipe()) id: string,
    @CurrentUser() user: AuthenticatedUser,
  ) {
    return this.lifecycle.archive('appendix', id, user.id);
  }
  @Post('contracts/:id/unarchive')
  @HttpCode(204)
  @ApiNoContentResponse()
  restoreContract(
    @Param('id', new ParseUUIDPipe()) id: string,
    @CurrentUser() user: AuthenticatedUser,
  ) {
    return this.lifecycle.archive('contract', id, user.id, true);
  }
  @Post('appendices/:id/unarchive')
  @HttpCode(204)
  @ApiNoContentResponse()
  restoreAppendix(
    @Param('id', new ParseUUIDPipe()) id: string,
    @CurrentUser() user: AuthenticatedUser,
  ) {
    return this.lifecycle.archive('appendix', id, user.id, true);
  }
}
