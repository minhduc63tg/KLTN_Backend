import {
  Body,
  CanActivate,
  Controller,
  ExecutionContext,
  Get,
  Header,
  HttpCode,
  Injectable,
  Param,
  ParseFilePipeBuilder,
  ParseUUIDPipe,
  Post,
  Req,
  StreamableFile,
  UploadedFile,
  UseGuards,
  UseInterceptors,
} from '@nestjs/common';
import { FileInterceptor } from '@nestjs/platform-express';
import {
  ApiBearerAuth,
  ApiBody,
  ApiConsumes,
  ApiOperation,
  ApiProperty,
  ApiTags,
} from '@nestjs/swagger';
import { Matches } from 'class-validator';
import type { Request } from 'express';
import { CurrentUser } from '../../common/decorators/current-user.decorator.js';
import { JwtAuthGuard } from '../../common/guards/jwt-auth.guard.js';
import type { AuthenticatedUser } from '../../common/types/authenticated-user.type.js';
import { GuestDocumentsService } from './guest-documents.service.js';

type GuestRequest = Request & {
  guestDocument: Awaited<ReturnType<GuestDocumentsService['authorize']>>;
};
export class VerifyReceiptOtpDto {
  @ApiProperty({ example: '123456' })
  @Matches(/^\d{6}$/)
  otp!: string;
}

@Injectable()
export class GuestDocumentGuard implements CanActivate {
  constructor(private readonly documents: GuestDocumentsService) {}
  async canActivate(context: ExecutionContext): Promise<boolean> {
    const request = context.switchToHttp().getRequest<GuestRequest>();
    const id = await new ParseUUIDPipe().transform(String(request.params.id ?? ''), {
      type: 'param',
    });
    request.guestDocument = await this.documents.authorize(id!, request.get('authorization'));
    return true;
  }
}

@ApiTags('guest final documents')
@Controller('guest-documents')
export class GuestDocumentsController {
  constructor(private readonly documents: GuestDocumentsService) {}
  @Post(':id/otp/request')
  @HttpCode(200)
  @Header('Cache-Control', 'no-store')
  @ApiOperation({ summary: 'Send a receipt OTP only to the original guest signer email' })
  requestOtp(@Param('id', new ParseUUIDPipe()) id: string, @Req() request: Request) {
    return this.documents.requestOtp(id, request.ip ?? request.socket.remoteAddress ?? 'unknown');
  }
  @Post(':id/otp/verify')
  @HttpCode(200)
  @Header('Cache-Control', 'no-store')
  @ApiOperation({ summary: 'Exchange a one-use OTP for a ten-minute final-document-only session' })
  verifyOtp(
    @Param('id', new ParseUUIDPipe()) id: string,
    @Body() dto: VerifyReceiptOtpDto,
    @Req() request: Request,
  ) {
    return this.documents.verifyOtp(
      id,
      dto.otp,
      request.ip ?? request.socket.remoteAddress ?? 'unknown',
    );
  }
  @Get(':id')
  @UseGuards(GuestDocumentGuard)
  @Header('Cache-Control', 'no-store')
  @ApiOperation({ summary: 'Read final-document metadata with an exact scoped receipt session' })
  metadata(@Req() request: GuestRequest) {
    return this.documents.metadata(request.guestDocument);
  }

  @Get(':id/file')
  @UseGuards(GuestDocumentGuard)
  @Header('Cache-Control', 'no-store')
  @Header('X-Content-Type-Options', 'nosniff')
  @ApiOperation({ summary: 'Download canonical final-PDF bytes after scope and hash checks' })
  async download(@Req() request: GuestRequest): Promise<StreamableFile> {
    const row = request.guestDocument;
    return new StreamableFile(await this.documents.download(row), {
      type: 'application/pdf',
      disposition: `attachment; filename="final-signed-${row.artifactId}.pdf"`,
    });
  }

  @Get(':id/verification')
  @UseGuards(GuestDocumentGuard)
  @Header('Cache-Control', 'no-store')
  @ApiOperation({ summary: 'Verify the final-PDF stored record without public QR publication' })
  verify(@Req() request: GuestRequest) {
    return this.documents.verify(request.guestDocument);
  }

  @Post(':id/verification/file')
  @HttpCode(200)
  @UseGuards(GuestDocumentGuard)
  @UseInterceptors(FileInterceptor('file', { limits: { fileSize: 50 * 1024 * 1024, files: 1 } }))
  @Header('Cache-Control', 'no-store')
  @ApiOperation({ summary: 'Compare an uploaded final PDF using scoped guest access' })
  @ApiConsumes('multipart/form-data')
  @ApiBody({
    schema: {
      type: 'object',
      required: ['file'],
      properties: { file: { type: 'string', format: 'binary' } },
    },
  })
  verifyFile(
    @Req() request: GuestRequest,
    @UploadedFile(
      new ParseFilePipeBuilder()
        .addMaxSizeValidator({ maxSize: 50 * 1024 * 1024 })
        .build({ fileIsRequired: true }),
    )
    file: Express.Multer.File,
  ) {
    return this.documents.verify(request.guestDocument, file.buffer);
  }
}

@ApiTags('guest final documents')
@ApiBearerAuth()
@UseGuards(JwtAuthGuard)
@Controller('final-artifacts')
export class GuestDocumentDeliveryController {
  constructor(private readonly documents: GuestDocumentsService) {}
  @Post(':id/guest-delivery')
  @HttpCode(202)
  @ApiOperation({
    summary:
      'Queue final-PDF pickup emails for guests; owner-only, 15-minute cooldown per recipient',
  })
  queue(@Param('id', new ParseUUIDPipe()) id: string, @CurrentUser() user: AuthenticatedUser) {
    return this.documents.queueByOwner(id, user.id);
  }
}
