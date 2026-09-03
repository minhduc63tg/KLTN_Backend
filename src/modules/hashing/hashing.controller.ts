import {
  Controller,
  ParseFilePipeBuilder,
  Post,
  UploadedFile,
  UseGuards,
  UseInterceptors,
} from '@nestjs/common';
import {
  ApiBearerAuth,
  ApiBody,
  ApiConsumes,
  ApiCreatedResponse,
  ApiOperation,
  ApiTags,
} from '@nestjs/swagger';
import { FileInterceptor } from '@nestjs/platform-express';
import { JwtAuthGuard } from '../../common/guards/jwt-auth.guard.js';
import { FileHashResponseDto } from './dto/file-hash-response.dto.js';
import { HashingService } from './hashing.service.js';

const MAX_DOCUMENT_SIZE = 20 * 1024 * 1024;

@ApiTags('hashing')
@ApiBearerAuth()
@UseGuards(JwtAuthGuard)
@Controller('hashing')
export class HashingController {
  constructor(private readonly hashingService: HashingService) {}

  @Post('file')
  @UseInterceptors(FileInterceptor('file', { limits: { fileSize: MAX_DOCUMENT_SIZE, files: 1 } }))
  @ApiOperation({ summary: 'Calculate the canonical SHA-256 hash of a PDF, PNG, or JPEG file' })
  @ApiConsumes('multipart/form-data')
  @ApiBody({
    schema: {
      type: 'object',
      required: ['file'],
      properties: { file: { type: 'string', format: 'binary' } },
    },
  })
  @ApiCreatedResponse({ type: FileHashResponseDto })
  hashFile(
    @UploadedFile(
      new ParseFilePipeBuilder()
        .addMaxSizeValidator({ maxSize: MAX_DOCUMENT_SIZE })
        .build({ fileIsRequired: true }),
    )
    file: Express.Multer.File,
  ): FileHashResponseDto {
    this.hashingService.assertSupportedDocument(file.buffer);
    return {
      fileName: file.originalname,
      mimeType: file.mimetype,
      size: file.size,
      fileHash: this.hashingService.hashBuffer(file.buffer),
    };
  }
}
