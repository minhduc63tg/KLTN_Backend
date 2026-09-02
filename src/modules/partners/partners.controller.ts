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
  Post,
  Query,
  UseGuards,
} from '@nestjs/common';
import {
  ApiBearerAuth,
  ApiCreatedResponse,
  ApiNoContentResponse,
  ApiOkResponse,
  ApiOperation,
  ApiTags,
} from '@nestjs/swagger';
import { CurrentUser } from '../../common/decorators/current-user.decorator.js';
import { JwtAuthGuard } from '../../common/guards/jwt-auth.guard.js';
import type { AuthenticatedUser } from '../../common/types/authenticated-user.type.js';
import { CreatePartnerDto } from './dto/create-partner.dto.js';
import { ListPartnersQueryDto } from './dto/list-partners-query.dto.js';
import { PaginatedPartnersResponseDto, PartnerResponseDto } from './dto/partner-response.dto.js';
import { UpdatePartnerDto } from './dto/update-partner.dto.js';
import { PartnersService } from './partners.service.js';

@ApiTags('partners')
@ApiBearerAuth()
@UseGuards(JwtAuthGuard)
@Controller('partners')
export class PartnersController {
  constructor(private readonly partnersService: PartnersService) {}

  @Post()
  @ApiOperation({ summary: 'Create a partner for the current account' })
  @ApiCreatedResponse({ type: PartnerResponseDto })
  create(
    @CurrentUser() user: AuthenticatedUser,
    @Body() dto: CreatePartnerDto,
  ): Promise<PartnerResponseDto> {
    return this.partnersService.create(user.id, dto);
  }

  @Get()
  @ApiOperation({ summary: 'List partners owned by the current account' })
  @ApiOkResponse({ type: PaginatedPartnersResponseDto })
  list(
    @CurrentUser() user: AuthenticatedUser,
    @Query() query: ListPartnersQueryDto,
  ): Promise<PaginatedPartnersResponseDto> {
    return this.partnersService.list(user.id, query);
  }

  @Get(':id')
  @ApiOperation({ summary: 'Get an owned partner' })
  @ApiOkResponse({ type: PartnerResponseDto })
  get(
    @Param('id', new ParseUUIDPipe()) id: string,
    @CurrentUser() user: AuthenticatedUser,
  ): Promise<PartnerResponseDto> {
    return this.partnersService.getOwned(id, user.id);
  }

  @Patch(':id')
  @ApiOperation({ summary: 'Update an owned partner' })
  @ApiOkResponse({ type: PartnerResponseDto })
  update(
    @Param('id', new ParseUUIDPipe()) id: string,
    @CurrentUser() user: AuthenticatedUser,
    @Body() dto: UpdatePartnerDto,
  ): Promise<PartnerResponseDto> {
    return this.partnersService.update(id, user.id, dto);
  }

  @Delete(':id')
  @HttpCode(HttpStatus.NO_CONTENT)
  @ApiOperation({ summary: 'Delete an owned partner; linked contracts keep a null partner' })
  @ApiNoContentResponse()
  async remove(
    @Param('id', new ParseUUIDPipe()) id: string,
    @CurrentUser() user: AuthenticatedUser,
  ): Promise<void> {
    await this.partnersService.remove(id, user.id);
  }
}
