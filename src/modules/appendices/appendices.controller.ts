import {
  Body,
  Controller,
  Delete,
  Get,
  HttpCode,
  HttpStatus,
  Param,
  ParseFilePipeBuilder,
  ParseUUIDPipe,
  Patch,
  UploadedFile,
  UseGuards,
  UseInterceptors,
} from '@nestjs/common';
import { FileInterceptor } from '@nestjs/platform-express';
import {
  ApiBearerAuth,
  ApiBody,
  ApiConsumes,
  ApiNoContentResponse,
  ApiOkResponse,
  ApiOperation,
  ApiTags,
} from '@nestjs/swagger';
import { CurrentUser } from '../../common/decorators/current-user.decorator.js';
import { JwtAuthGuard } from '../../common/guards/jwt-auth.guard.js';
import type { AuthenticatedUser } from '../../common/types/authenticated-user.type.js';
import { AppendicesService } from './appendices.service.js';
import { AppendixResponseDto } from './dto/appendix-response.dto.js';
import { UpdateAppendixDto } from './dto/update-appendix.dto.js';

const MAX_DOCUMENT_SIZE = 20 * 1024 * 1024;

@ApiTags('appendices')
@ApiBearerAuth()
@UseGuards(JwtAuthGuard)
@Controller('appendices')
export class AppendicesController {
  constructor(private readonly appendicesService: AppendicesService) {}

  @Get(':id')
  @ApiOperation({ summary: 'Get an appendix belonging to an owned contract' })
  @ApiOkResponse({ type: AppendixResponseDto })
  get(
    @Param('id', new ParseUUIDPipe()) id: string,
    @CurrentUser() user: AuthenticatedUser,
  ): Promise<AppendixResponseDto> {
    return this.appendicesService.getOwned(id, user.id);
  }

  @Patch(':id')
  @UseInterceptors(FileInterceptor('file', { limits: { fileSize: MAX_DOCUMENT_SIZE, files: 1 } }))
  @ApiOperation({ summary: 'Update a draft appendix under a draft contract' })
  @ApiConsumes('multipart/form-data')
  @ApiBody({
    schema: {
      type: 'object',
      properties: {
        code: { type: 'string', maxLength: 100 },
        title: { type: 'string', maxLength: 500 },
        effectiveDate: { type: 'string', format: 'date', nullable: true },
        file: { type: 'string', format: 'binary' },
      },
    },
  })
  @ApiOkResponse({ type: AppendixResponseDto })
  update(
    @Param('id', new ParseUUIDPipe()) id: string,
    @CurrentUser() user: AuthenticatedUser,
    @Body() dto: UpdateAppendixDto,
    @UploadedFile(
      new ParseFilePipeBuilder()
        .addMaxSizeValidator({ maxSize: MAX_DOCUMENT_SIZE })
        .build({ fileIsRequired: false }),
    )
    file?: Express.Multer.File,
  ): Promise<AppendixResponseDto> {
    return this.appendicesService.update(id, user.id, dto, file);
  }

  @Delete(':id')
  @HttpCode(HttpStatus.NO_CONTENT)
  @ApiOperation({ summary: 'Delete a draft appendix under a draft contract' })
  @ApiNoContentResponse()
  async remove(
    @Param('id', new ParseUUIDPipe()) id: string,
    @CurrentUser() user: AuthenticatedUser,
  ): Promise<void> {
    await this.appendicesService.remove(id, user.id);
  }
}
