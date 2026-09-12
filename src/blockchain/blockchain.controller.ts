import {
  Body,
  Controller,
  Get,
  Param,
  ParseFilePipeBuilder,
  ParseUUIDPipe,
  Post,
  UploadedFile,
  UseGuards,
  UseInterceptors,
} from '@nestjs/common';
import { FileInterceptor } from '@nestjs/platform-express';
import {
  ApiBearerAuth,
  ApiBody,
  ApiConsumes,
  ApiCreatedResponse,
  ApiOkResponse,
  ApiOperation,
  ApiTags,
} from '@nestjs/swagger';
import { CurrentUser } from '../common/decorators/current-user.decorator.js';
import { JwtAuthGuard } from '../common/guards/jwt-auth.guard.js';
import type { AuthenticatedUser } from '../common/types/authenticated-user.type.js';
import { AnchorBatchResponseDto } from './dto/anchor-batch-response.dto.js';
import { AnchorAppendixDto } from './dto/anchor-appendix.dto.js';
import { AnchorContractDto } from './dto/anchor-contract.dto.js';
import { AppendixVerificationResponseDto } from './dto/appendix-verification-response.dto.js';
import { ContractVersionVerificationResponseDto } from './dto/contract-version-verification-response.dto.js';
import { AnchoringService } from './anchoring.service.js';
import { VerificationService } from './verification.service.js';

const MAX_DOCUMENT_SIZE = 20 * 1024 * 1024;

@ApiTags('blockchain')
@ApiBearerAuth()
@UseGuards(JwtAuthGuard)
@Controller('blockchain')
export class BlockchainController {
  constructor(
    private readonly anchoringService: AnchoringService,
    private readonly verificationService: VerificationService,
  ) {}

  @Post('anchor')
  @ApiOperation({ summary: 'Anchor the current account contract frozen signing version' })
  @ApiCreatedResponse({ type: AnchorBatchResponseDto })
  anchor(
    @CurrentUser() user: AuthenticatedUser,
    @Body() dto: AnchorContractDto,
  ): Promise<AnchorBatchResponseDto> {
    return this.anchoringService.anchorContract(dto.contractId, user.id);
  }

  @Post('anchor/appendix')
  @ApiOperation({ summary: 'Anchor an owned signed appendix using its persisted file hash' })
  @ApiCreatedResponse({ type: AnchorBatchResponseDto })
  anchorAppendix(
    @CurrentUser() user: AuthenticatedUser,
    @Body() dto: AnchorAppendixDto,
  ): Promise<AnchorBatchResponseDto> {
    return this.anchoringService.anchorAppendix(dto.appendixId, user.id);
  }

  @Get('verify/contract-version/:id')
  @ApiOperation({ summary: 'Verify an owned frozen contract version against the blockchain' })
  @ApiOkResponse({ type: ContractVersionVerificationResponseDto })
  verifyContractVersion(
    @Param('id', new ParseUUIDPipe()) id: string,
    @CurrentUser() user: AuthenticatedUser,
  ): Promise<ContractVersionVerificationResponseDto> {
    return this.verificationService.verifyContractVersion(id, user.id);
  }

  @Post('verify/contract-version/:id/file')
  @UseInterceptors(FileInterceptor('file', { limits: { fileSize: MAX_DOCUMENT_SIZE, files: 1 } }))
  @ApiOperation({ summary: 'Verify an uploaded file against an owned frozen contract version' })
  @ApiConsumes('multipart/form-data')
  @ApiBody({
    schema: {
      type: 'object',
      required: ['file'],
      properties: { file: { type: 'string', format: 'binary' } },
    },
  })
  @ApiOkResponse({ type: ContractVersionVerificationResponseDto })
  verifyContractVersionFile(
    @Param('id', new ParseUUIDPipe()) id: string,
    @CurrentUser() user: AuthenticatedUser,
    @UploadedFile(
      new ParseFilePipeBuilder()
        .addMaxSizeValidator({ maxSize: MAX_DOCUMENT_SIZE })
        .build({ fileIsRequired: true }),
    )
    file: Express.Multer.File,
  ): Promise<ContractVersionVerificationResponseDto> {
    return this.verificationService.verifyContractVersionFile(id, user.id, file.buffer);
  }

  @Get('verify/appendix/:id')
  @ApiOperation({ summary: 'Verify an owned appendix against the blockchain' })
  @ApiOkResponse({ type: AppendixVerificationResponseDto })
  verifyAppendix(
    @Param('id', new ParseUUIDPipe()) id: string,
    @CurrentUser() user: AuthenticatedUser,
  ): Promise<AppendixVerificationResponseDto> {
    return this.verificationService.verifyAppendix(id, user.id);
  }

  @Post('verify/appendix/:id/file')
  @UseInterceptors(FileInterceptor('file', { limits: { fileSize: MAX_DOCUMENT_SIZE, files: 1 } }))
  @ApiOperation({ summary: 'Verify an uploaded file against an owned appendix' })
  @ApiConsumes('multipart/form-data')
  @ApiBody({
    schema: {
      type: 'object',
      required: ['file'],
      properties: { file: { type: 'string', format: 'binary' } },
    },
  })
  @ApiOkResponse({ type: AppendixVerificationResponseDto })
  verifyAppendixFile(
    @Param('id', new ParseUUIDPipe()) id: string,
    @CurrentUser() user: AuthenticatedUser,
    @UploadedFile(
      new ParseFilePipeBuilder()
        .addMaxSizeValidator({ maxSize: MAX_DOCUMENT_SIZE })
        .build({ fileIsRequired: true }),
    )
    file: Express.Multer.File,
  ): Promise<AppendixVerificationResponseDto> {
    return this.verificationService.verifyAppendixFile(id, user.id, file.buffer);
  }
}
