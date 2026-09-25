import {
  Body,
  Controller,
  Get,
  Param,
  ParseFilePipeBuilder,
  ParseUUIDPipe,
  Post,
  Query,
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
import { AppendicesService } from './appendices.service.js';
import {
  AppendixResponseDto,
  PaginatedAppendicesResponseDto,
} from './dto/appendix-response.dto.js';
import { CreateAppendixDto } from './dto/create-appendix.dto.js';
import { ListAppendicesQueryDto } from './dto/list-appendices-query.dto.js';

const MAX_DOCUMENT_SIZE = 20 * 1024 * 1024;

@ApiTags('appendices')
@ApiBearerAuth()
@UseGuards(JwtAuthGuard)
@Controller('contracts/:contractId/appendices')
export class ContractAppendicesController {
  constructor(private readonly appendicesService: AppendicesService) {}

  @Post()
  @UseInterceptors(FileInterceptor('file', { limits: { fileSize: MAX_DOCUMENT_SIZE, files: 1 } }))
  @ApiOperation({ summary: 'Upload and create an appendix under an eligible owned contract' })
  @ApiConsumes('multipart/form-data')
  @ApiBody({
    schema: {
      type: 'object',
      required: ['code', 'title', 'file'],
      properties: {
        code: { type: 'string', maxLength: 100 },
        title: { type: 'string', maxLength: 500 },
        effectiveDate: { type: 'string', format: 'date' },
        file: { type: 'string', format: 'binary' },
      },
    },
  })
  @ApiCreatedResponse({ type: AppendixResponseDto })
  create(
    @Param('contractId', new ParseUUIDPipe()) contractId: string,
    @CurrentUser() user: AuthenticatedUser,
    @Body() dto: CreateAppendixDto,
    @UploadedFile(
      new ParseFilePipeBuilder()
        .addMaxSizeValidator({ maxSize: MAX_DOCUMENT_SIZE })
        .build({ fileIsRequired: true }),
    )
    file: Express.Multer.File,
  ): Promise<AppendixResponseDto> {
    return this.appendicesService.create(contractId, user.id, file, dto);
  }

  @Get()
  @ApiOperation({ summary: 'List appendices under an owned contract' })
  @ApiOkResponse({ type: PaginatedAppendicesResponseDto })
  list(
    @Param('contractId', new ParseUUIDPipe()) contractId: string,
    @CurrentUser() user: AuthenticatedUser,
    @Query() query: ListAppendicesQueryDto,
  ): Promise<PaginatedAppendicesResponseDto> {
    return this.appendicesService.list(contractId, user.id, query);
  }
}
