import {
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
  ApiBody,
  ApiConsumes,
  ApiCreatedResponse,
  ApiOkResponse,
  ApiOperation,
  ApiTags,
} from '@nestjs/swagger';
import { CurrentUser } from '../../common/decorators/current-user.decorator.js';
import { JwtAuthGuard } from '../../common/guards/jwt-auth.guard.js';
import type { AuthenticatedUser } from '../../common/types/authenticated-user.type.js';
import { IssuePublicVerificationResponseDto } from './dto/issue-public-verification-response.dto.js';
import { PublicVerificationResponseDto } from './dto/public-verification-response.dto.js';
import { QrService } from './qr.service.js';

// The service keeps source documents at 20 MiB and permits final PDFs up to 50 MiB.
const MAX_DOCUMENT_SIZE = 50 * 1024 * 1024;

@ApiTags('qr')
@ApiBearerAuth()
@UseGuards(JwtAuthGuard)
@Controller('qr')
export class QrController {
  constructor(private readonly qrService: QrService) {}

  @Post('contract-version/:id')
  @ApiOperation({
    summary: 'Issue or rotate the public verification code for an owned anchored version',
  })
  @ApiCreatedResponse({ type: IssuePublicVerificationResponseDto })
  issueContractVersionCode(
    @Param('id', new ParseUUIDPipe()) id: string,
    @CurrentUser() user: AuthenticatedUser,
  ): Promise<IssuePublicVerificationResponseDto> {
    return this.qrService.issueContractVersionCode(id, user.id);
  }

  @Post('appendix/:id')
  @ApiOperation({
    summary: 'Issue or rotate the public verification code for an owned anchored appendix',
  })
  @ApiCreatedResponse({ type: IssuePublicVerificationResponseDto })
  issueAppendixCode(
    @Param('id', new ParseUUIDPipe()) id: string,
    @CurrentUser() user: AuthenticatedUser,
  ): Promise<IssuePublicVerificationResponseDto> {
    return this.qrService.issueAppendixCode(id, user.id);
  }

  @Post('final-artifact/:id')
  @ApiOperation({
    summary: 'Issue or rotate the public verification code for an owned anchored final PDF',
  })
  @ApiCreatedResponse({ type: IssuePublicVerificationResponseDto })
  issueFinalArtifactCode(
    @Param('id', new ParseUUIDPipe()) id: string,
    @CurrentUser() user: AuthenticatedUser,
  ): Promise<IssuePublicVerificationResponseDto> {
    return this.qrService.issueFinalArtifactCode(id, user.id);
  }
}

@ApiTags('public-verification')
@Controller('public/verification')
export class PublicVerificationController {
  constructor(private readonly qrService: QrService) {}

  @Get(':code')
  @ApiOperation({ summary: 'Verify a published document without authentication' })
  @ApiOkResponse({ type: PublicVerificationResponseDto })
  verifyCode(@Param('code') code: string): Promise<PublicVerificationResponseDto> {
    return this.qrService.verifyCode(code);
  }

  @Post(':code/file')
  @HttpCode(HttpStatus.OK)
  @UseInterceptors(FileInterceptor('file', { limits: { fileSize: MAX_DOCUMENT_SIZE, files: 1 } }))
  @ApiOperation({ summary: 'Verify uploaded document bytes using a public verification code' })
  @ApiConsumes('multipart/form-data')
  @ApiBody({
    schema: {
      type: 'object',
      required: ['file'],
      properties: { file: { type: 'string', format: 'binary' } },
    },
  })
  @ApiOkResponse({ type: PublicVerificationResponseDto })
  verifyCodeFile(
    @Param('code') code: string,
    @UploadedFile(
      new ParseFilePipeBuilder()
        .addMaxSizeValidator({ maxSize: MAX_DOCUMENT_SIZE })
        .build({ fileIsRequired: true }),
    )
    file: Express.Multer.File,
  ): Promise<PublicVerificationResponseDto> {
    return this.qrService.verifyCodeFile(code, file.buffer);
  }
}
