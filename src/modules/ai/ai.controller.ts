import {
  Body,
  Controller,
  HttpCode,
  HttpStatus,
  Param,
  ParseUUIDPipe,
  Post,
  UseGuards,
} from '@nestjs/common';
import { ApiBearerAuth, ApiBody, ApiOkResponse, ApiOperation, ApiTags } from '@nestjs/swagger';
import { CurrentUser } from '../../common/decorators/current-user.decorator.js';
import { JwtAuthGuard } from '../../common/guards/jwt-auth.guard.js';
import type { AuthenticatedUser } from '../../common/types/authenticated-user.type.js';
import { AiExtractionService } from './ai-extraction.service.js';
import { ContractExtractionResponseDto } from './dto/contract-extraction-response.dto.js';
import { ExtractContractDto } from './dto/extract-contract.dto.js';

@ApiTags('ai-extraction')
@ApiBearerAuth()
@UseGuards(JwtAuthGuard)
@Controller('contracts')
export class AiController {
  constructor(private readonly extractionService: AiExtractionService) {}

  @Post(':contractId/versions/:versionId/extraction')
  @HttpCode(HttpStatus.OK)
  @ApiOperation({
    summary: 'Extract structured review data from an owned draft contract version',
  })
  @ApiBody({ type: ExtractContractDto, required: false })
  @ApiOkResponse({ type: ContractExtractionResponseDto })
  extractContractVersion(
    @Param('contractId', new ParseUUIDPipe()) contractId: string,
    @Param('versionId', new ParseUUIDPipe()) versionId: string,
    @CurrentUser() user: AuthenticatedUser,
    @Body() dto: ExtractContractDto,
  ): Promise<ContractExtractionResponseDto> {
    return this.extractionService.extractContractVersion(
      contractId,
      versionId,
      user.id,
      dto?.refresh ?? false,
    );
  }
}
