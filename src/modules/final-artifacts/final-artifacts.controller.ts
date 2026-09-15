import { Controller, Get, Param, ParseUUIDPipe, Post, UseGuards } from '@nestjs/common';
import {
  ApiBearerAuth,
  ApiCreatedResponse,
  ApiOkResponse,
  ApiOperation,
  ApiTags,
} from '@nestjs/swagger';
import { CurrentUser } from '../../common/decorators/current-user.decorator.js';
import { JwtAuthGuard } from '../../common/guards/jwt-auth.guard.js';
import type { AuthenticatedUser } from '../../common/types/authenticated-user.type.js';
import { FinalArtifactResponseDto } from './dto/final-artifact-response.dto.js';
import { FinalArtifactsService } from './final-artifacts.service.js';

@ApiTags('final signed artifacts')
@ApiBearerAuth()
@UseGuards(JwtAuthGuard)
@Controller()
export class FinalArtifactsController {
  constructor(private readonly finalArtifactsService: FinalArtifactsService) {}

  @Post('contracts/:contractId/final-artifact')
  @ApiOperation({
    summary: 'Idempotently generate or return an owned contract final signed PDF',
  })
  @ApiCreatedResponse({ type: FinalArtifactResponseDto })
  generateContract(
    @Param('contractId', new ParseUUIDPipe()) contractId: string,
    @CurrentUser() user: AuthenticatedUser,
  ): Promise<FinalArtifactResponseDto> {
    return this.finalArtifactsService.generateForContract(contractId, user.id);
  }

  @Get('contracts/:contractId/final-artifact')
  @ApiOperation({
    summary: 'Get an owned contract final signed artifact and signer evidence',
  })
  @ApiOkResponse({ type: FinalArtifactResponseDto })
  getContract(
    @Param('contractId', new ParseUUIDPipe()) contractId: string,
    @CurrentUser() user: AuthenticatedUser,
  ): Promise<FinalArtifactResponseDto> {
    return this.finalArtifactsService.getForContract(contractId, user.id);
  }

  @Post('appendices/:appendixId/final-artifact')
  @ApiOperation({
    summary: 'Idempotently generate or return an owned appendix final signed PDF',
  })
  @ApiCreatedResponse({ type: FinalArtifactResponseDto })
  generateAppendix(
    @Param('appendixId', new ParseUUIDPipe()) appendixId: string,
    @CurrentUser() user: AuthenticatedUser,
  ): Promise<FinalArtifactResponseDto> {
    return this.finalArtifactsService.generateForAppendix(appendixId, user.id);
  }

  @Get('appendices/:appendixId/final-artifact')
  @ApiOperation({
    summary: 'Get an owned appendix final signed artifact and signer evidence',
  })
  @ApiOkResponse({ type: FinalArtifactResponseDto })
  getAppendix(
    @Param('appendixId', new ParseUUIDPipe()) appendixId: string,
    @CurrentUser() user: AuthenticatedUser,
  ): Promise<FinalArtifactResponseDto> {
    return this.finalArtifactsService.getForAppendix(appendixId, user.id);
  }
}
