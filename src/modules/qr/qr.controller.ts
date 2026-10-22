import {
  Body,
  Controller,
  Get,
  Header,
  HttpCode,
  HttpStatus,
  Param,
  ParseEnumPipe,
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
import {
  ChangeQrPublicationDto,
  QrPublicationResponseDto,
  QrTarget,
} from './dto/qr-publication.dto.js';

// The service keeps source documents at 20 MiB and permits final PDFs up to 50 MiB.
const MAX_DOCUMENT_SIZE = 50 * 1024 * 1024;

@ApiTags('qr')
@ApiBearerAuth()
@UseGuards(JwtAuthGuard)
@Controller('qr')
export class QrController {
  constructor(private readonly qrService: QrService) {}

  @Post('contract-version/:id')
  @Header('Cache-Control', 'no-store')
  @ApiOperation({
    summary: 'Get or create a stable public code for an owned anchored version (does not rotate)',
  })
  @ApiCreatedResponse({ type: IssuePublicVerificationResponseDto })
  issueContractVersionCode(
    @Param('id', new ParseUUIDPipe()) id: string,
    @CurrentUser() user: AuthenticatedUser,
  ): Promise<IssuePublicVerificationResponseDto> {
    return this.qrService.issueContractVersionCode(id, user.id);
  }

  @Post('appendix/:id')
  @Header('Cache-Control', 'no-store')
  @ApiOperation({
    summary: 'Get or create a stable public code for an owned anchored appendix (does not rotate)',
  })
  @ApiCreatedResponse({ type: IssuePublicVerificationResponseDto })
  issueAppendixCode(
    @Param('id', new ParseUUIDPipe()) id: string,
    @CurrentUser() user: AuthenticatedUser,
  ): Promise<IssuePublicVerificationResponseDto> {
    return this.qrService.issueAppendixCode(id, user.id);
  }

  @Post('final-artifact/:id')
  @Header('Cache-Control', 'no-store')
  @ApiOperation({
    summary: 'Get or create a stable public code for an owned anchored final PDF (does not rotate)',
  })
  @ApiCreatedResponse({ type: IssuePublicVerificationResponseDto })
  issueFinalArtifactCode(
    @Param('id', new ParseUUIDPipe()) id: string,
    @CurrentUser() user: AuthenticatedUser,
  ): Promise<IssuePublicVerificationResponseDto> {
    return this.qrService.issueFinalArtifactCode(id, user.id);
  }

  @Get(':target/:id')
  @Header('Cache-Control', 'no-store')
  @ApiOperation({ summary: 'Retrieve the current publication without issuing or changing a code' })
  @ApiOkResponse({ type: QrPublicationResponseDto })
  getPublication(
    @Param('target', new ParseEnumPipe(QrTarget)) target: QrTarget,
    @Param('id', new ParseUUIDPipe()) id: string,
    @CurrentUser() user: AuthenticatedUser,
  ): Promise<QrPublicationResponseDto> {
    return this.qrService.getPublication(target, id, user.id);
  }

  @Post(':target/:id/rotate')
  @HttpCode(HttpStatus.OK)
  @Header('Cache-Control', 'no-store')
  @ApiOperation({ summary: 'Explicitly replace the public code, invalidating all previous links' })
  @ApiOkResponse({ type: QrPublicationResponseDto })
  rotateCode(
    @Param('target', new ParseEnumPipe(QrTarget)) target: QrTarget,
    @Param('id', new ParseUUIDPipe()) id: string,
    @CurrentUser() user: AuthenticatedUser,
    @Body() dto: ChangeQrPublicationDto,
  ): Promise<QrPublicationResponseDto> {
    return this.qrService.rotateCode(target, id, user.id, dto.expectedRevision);
  }

  @Post(':target/:id/revoke')
  @HttpCode(HttpStatus.OK)
  @Header('Cache-Control', 'no-store')
  @ApiOperation({
    summary: 'Revoke public verification without deleting documents or blockchain evidence',
  })
  @ApiOkResponse({ type: QrPublicationResponseDto })
  revokeCode(
    @Param('target', new ParseEnumPipe(QrTarget)) target: QrTarget,
    @Param('id', new ParseUUIDPipe()) id: string,
    @CurrentUser() user: AuthenticatedUser,
    @Body() dto: ChangeQrPublicationDto,
  ): Promise<QrPublicationResponseDto> {
    return this.qrService.revokeCode(target, id, user.id, dto.expectedRevision);
  }
}

@ApiTags('public-verification')
@Controller('public/verification')
export class PublicVerificationController {
  constructor(private readonly qrService: QrService) {}

  @Get(':code')
  @Header('Cache-Control', 'no-store')
  @Header('X-Robots-Tag', 'noindex, nofollow')
  @ApiOperation({ summary: 'Verify a published document without authentication' })
  @ApiOkResponse({ type: PublicVerificationResponseDto })
  verifyCode(@Param('code') code: string): Promise<PublicVerificationResponseDto> {
    return this.qrService.verifyCode(code);
  }

  @Post(':code/file')
  @Header('Cache-Control', 'no-store')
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
