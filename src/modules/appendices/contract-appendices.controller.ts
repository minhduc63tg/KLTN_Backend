import {
  Body,
  Controller,
  Get,
  Param,
  ParseUUIDPipe,
  Post,
  Query,
  UseGuards,
} from '@nestjs/common';
import {
  ApiBearerAuth,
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

@ApiTags('appendices')
@ApiBearerAuth()
@UseGuards(JwtAuthGuard)
@Controller('contracts/:contractId/appendices')
export class ContractAppendicesController {
  constructor(private readonly appendicesService: AppendicesService) {}

  @Post()
  @ApiOperation({ summary: 'Create an appendix directly under an owned draft contract' })
  @ApiCreatedResponse({ type: AppendixResponseDto })
  create(
    @Param('contractId', new ParseUUIDPipe()) contractId: string,
    @CurrentUser() user: AuthenticatedUser,
    @Body() dto: CreateAppendixDto,
  ): Promise<AppendixResponseDto> {
    return this.appendicesService.create(contractId, user.id, dto);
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
