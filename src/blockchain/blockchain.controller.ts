import {
  Body,
  Controller,
  Get,
  HttpCode,
  HttpStatus,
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
  ApiAcceptedResponse,
  ApiBody,
  ApiConsumes,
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
import { FinalArtifactVerificationResponseDto } from './dto/final-artifact-verification-response.dto.js';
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
  @HttpCode(HttpStatus.ACCEPTED)
  @ApiOperation({
    summary: 'Anchor the current account contract frozen signing version',
  })
  @ApiAcceptedResponse({ type: AnchorBatchResponseDto })
  anchor(
    @CurrentUser() user: AuthenticatedUser,
    @Body() dto: AnchorContractDto,
  ): Promise<AnchorBatchResponseDto> {
    return this.anchoringService.anchorContract(dto.contractId, user.id);
  }

  @Post('anchor/appendix')
  @HttpCode(HttpStatus.ACCEPTED)
  @ApiOperation({
    summary: 'Anchor an owned signed appendix using its persisted file hash',
  })
  @ApiAcceptedResponse({ type: AnchorBatchResponseDto })
  anchorAppendix(
    @CurrentUser() user: AuthenticatedUser,
    @Body() dto: AnchorAppendixDto,
  ): Promise<AnchorBatchResponseDto> {
    return this.anchoringService.anchorAppendix(dto.appendixId, user.id);
  }

  @Get('anchors/contract-version/:id/latest')
  @ApiOperation({ summary: 'Get the latest anchor operation for an owned contract version' })
  @ApiOkResponse({ type: AnchorBatchResponseDto })
  getLatestContractVersionAnchor(
    @Param('id', new ParseUUIDPipe()) id: string,
    @CurrentUser() user: AuthenticatedUser,
  ): Promise<AnchorBatchResponseDto> {
    return this.anchoringService.getLatestForContractVersion(id, user.id);
  }

  @Get('anchors/appendix/:id/latest')
  @ApiOperation({ summary: 'Get the latest anchor operation for an owned appendix' })
  @ApiOkResponse({ type: AnchorBatchResponseDto })
  getLatestAppendixAnchor(
    @Param('id', new ParseUUIDPipe()) id: string,
    @CurrentUser() user: AuthenticatedUser,
  ): Promise<AnchorBatchResponseDto> {
    return this.anchoringService.getLatestForAppendix(id, user.id);
  }

  @Get('anchors/:id')
  @ApiOperation({
    summary: 'Get reconciliation status for an owned anchor batch',
  })
  @ApiOkResponse({ type: AnchorBatchResponseDto })
  getAnchorBatch(
    @Param('id', new ParseUUIDPipe()) id: string,
    @CurrentUser() user: AuthenticatedUser,
  ): Promise<AnchorBatchResponseDto> {
    return this.anchoringService.getOwnedBatch(id, user.id);
  }

  @Post('anchors/:id/release-missing')
  @HttpCode(HttpStatus.OK)
  @ApiOperation({
    summary:
      'Owner-approved recovery of a confirmed anchor whose transaction disappeared; preserves historical evidence and sends no transaction',
  })
  @ApiOkResponse({ type: AnchorBatchResponseDto })
  releaseMissingAnchor(
    @Param('id', new ParseUUIDPipe()) id: string,
    @CurrentUser() user: AuthenticatedUser,
  ): Promise<AnchorBatchResponseDto> {
    return this.anchoringService.releaseMissingAnchor(id, user.id);
  }

  @Get('verify/contract-version/:id')
  @ApiOperation({
    summary: 'Verify an owned frozen contract version against the blockchain',
  })
  @ApiOkResponse({ type: ContractVersionVerificationResponseDto })
  verifyContractVersion(
    @Param('id', new ParseUUIDPipe()) id: string,
    @CurrentUser() user: AuthenticatedUser,
  ): Promise<ContractVersionVerificationResponseDto> {
    return this.verificationService.verifyContractVersion(id, user.id);
  }

  @Post('verify/contract-version/:id/file')
  @UseInterceptors(
    FileInterceptor('file', {
      limits: { fileSize: MAX_DOCUMENT_SIZE, files: 1 },
    }),
  )
  @ApiOperation({
    summary: 'Verify an uploaded file against an owned frozen contract version',
  })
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
  @UseInterceptors(
    FileInterceptor('file', {
      limits: { fileSize: MAX_DOCUMENT_SIZE, files: 1 },
    }),
  )
  @ApiOperation({
    summary: 'Verify an uploaded file against an owned appendix',
  })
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

  @Get('verify/final-artifact/:id')
  @ApiOperation({
    summary: 'Verify an owned canonical final signed PDF against blockchain',
  })
  @ApiOkResponse({ type: FinalArtifactVerificationResponseDto })
  verifyFinalArtifact(
    @Param('id', new ParseUUIDPipe()) id: string,
    @CurrentUser() user: AuthenticatedUser,
  ): Promise<FinalArtifactVerificationResponseDto> {
    return this.verificationService.verifyFinalArtifact(id, user.id);
  }

  @Post('verify/final-artifact/:id/file')
  @UseInterceptors(
    FileInterceptor('file', {
      limits: { fileSize: 50 * 1024 * 1024, files: 1 },
    }),
  )
  @ApiOperation({
    summary: 'Verify an uploaded final signed PDF against blockchain',
  })
  @ApiConsumes('multipart/form-data')
  @ApiBody({
    schema: {
      type: 'object',
      required: ['file'],
      properties: { file: { type: 'string', format: 'binary' } },
    },
  })
  @ApiOkResponse({ type: FinalArtifactVerificationResponseDto })
  verifyFinalArtifactFile(
    @Param('id', new ParseUUIDPipe()) id: string,
    @CurrentUser() user: AuthenticatedUser,
    @UploadedFile(
      new ParseFilePipeBuilder()
        .addMaxSizeValidator({ maxSize: 50 * 1024 * 1024 })
        .build({ fileIsRequired: true }),
    )
    file: Express.Multer.File,
  ): Promise<FinalArtifactVerificationResponseDto> {
    return this.verificationService.verifyFinalArtifactFile(id, user.id, file.buffer);
  }
}
