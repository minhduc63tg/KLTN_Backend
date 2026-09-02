import {
  Body,
  Controller,
  Delete,
  Get,
  HttpCode,
  HttpStatus,
  Param,
  ParseUUIDPipe,
  Patch,
  UseGuards,
} from '@nestjs/common';
import {
  ApiBearerAuth,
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
  @ApiOperation({ summary: 'Update a draft appendix under a draft contract' })
  @ApiOkResponse({ type: AppendixResponseDto })
  update(
    @Param('id', new ParseUUIDPipe()) id: string,
    @CurrentUser() user: AuthenticatedUser,
    @Body() dto: UpdateAppendixDto,
  ): Promise<AppendixResponseDto> {
    return this.appendicesService.update(id, user.id, dto);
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
