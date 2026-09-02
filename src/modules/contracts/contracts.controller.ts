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
import { ContractVersionResponseDto } from './dto/contract-version-response.dto.js';
import { CreateContractDto } from './dto/create-contract.dto.js';
import { CreateContractVersionDto } from './dto/create-contract-version.dto.js';
import { ContractResponseDto, PaginatedContractsResponseDto } from './dto/contract-response.dto.js';
import { ListContractsQueryDto } from './dto/list-contracts-query.dto.js';
import { UpdateContractDto } from './dto/update-contract.dto.js';
import { ContractsService } from './contracts.service.js';

@ApiTags('contracts')
@ApiBearerAuth()
@UseGuards(JwtAuthGuard)
@Controller('contracts')
export class ContractsController {
  constructor(private readonly contractsService: ContractsService) {}

  @Post()
  @ApiOperation({ summary: 'Create a draft contract' })
  @ApiCreatedResponse({ type: ContractResponseDto })
  create(
    @CurrentUser() user: AuthenticatedUser,
    @Body() dto: CreateContractDto,
  ): Promise<ContractResponseDto> {
    return this.contractsService.create(user.id, dto);
  }

  @Get()
  @ApiOperation({ summary: 'List contracts created by the current account' })
  @ApiOkResponse({ type: PaginatedContractsResponseDto })
  list(
    @CurrentUser() user: AuthenticatedUser,
    @Query() query: ListContractsQueryDto,
  ): Promise<PaginatedContractsResponseDto> {
    return this.contractsService.list(user.id, query);
  }

  @Get(':id')
  @ApiOperation({ summary: 'Get an owned contract' })
  @ApiOkResponse({ type: ContractResponseDto })
  get(
    @Param('id', new ParseUUIDPipe()) id: string,
    @CurrentUser() user: AuthenticatedUser,
  ): Promise<ContractResponseDto> {
    return this.contractsService.getOwned(id, user.id);
  }

  @Patch(':id')
  @ApiOperation({ summary: 'Update an owned draft contract' })
  @ApiOkResponse({ type: ContractResponseDto })
  update(
    @Param('id', new ParseUUIDPipe()) id: string,
    @CurrentUser() user: AuthenticatedUser,
    @Body() dto: UpdateContractDto,
  ): Promise<ContractResponseDto> {
    return this.contractsService.update(id, user.id, dto);
  }

  @Delete(':id')
  @HttpCode(HttpStatus.NO_CONTENT)
  @ApiOperation({ summary: 'Delete an owned draft contract' })
  @ApiNoContentResponse()
  async remove(
    @Param('id', new ParseUUIDPipe()) id: string,
    @CurrentUser() user: AuthenticatedUser,
  ): Promise<void> {
    await this.contractsService.remove(id, user.id);
  }

  @Post(':id/versions')
  @ApiOperation({ summary: 'Create the next version of an owned draft contract' })
  @ApiCreatedResponse({ type: ContractVersionResponseDto })
  createVersion(
    @Param('id', new ParseUUIDPipe()) id: string,
    @CurrentUser() user: AuthenticatedUser,
    @Body() dto: CreateContractVersionDto,
  ): Promise<ContractVersionResponseDto> {
    return this.contractsService.createVersion(id, user.id, dto);
  }

  @Get(':id/versions')
  @ApiOperation({ summary: 'List versions of an owned contract' })
  @ApiOkResponse({ type: [ContractVersionResponseDto] })
  listVersions(
    @Param('id', new ParseUUIDPipe()) id: string,
    @CurrentUser() user: AuthenticatedUser,
  ): Promise<ContractVersionResponseDto[]> {
    return this.contractsService.listVersions(id, user.id);
  }

  @Get(':id/versions/:versionId')
  @ApiOperation({ summary: 'Get a version of an owned contract' })
  @ApiOkResponse({ type: ContractVersionResponseDto })
  getVersion(
    @Param('id', new ParseUUIDPipe()) id: string,
    @Param('versionId', new ParseUUIDPipe()) versionId: string,
    @CurrentUser() user: AuthenticatedUser,
  ): Promise<ContractVersionResponseDto> {
    return this.contractsService.getVersion(id, versionId, user.id);
  }
}
