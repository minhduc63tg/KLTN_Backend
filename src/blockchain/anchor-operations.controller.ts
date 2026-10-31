import {
  Controller,
  Get,
  HttpCode,
  Param,
  ParseUUIDPipe,
  Post,
  Query,
  UseGuards,
} from '@nestjs/common';
import { ApiBearerAuth, ApiOkResponse, ApiOperation, ApiTags } from '@nestjs/swagger';
import { CurrentUser } from '../common/decorators/current-user.decorator.js';
import { Roles } from '../common/decorators/roles.decorator.js';
import { JwtAuthGuard } from '../common/guards/jwt-auth.guard.js';
import { RolesGuard } from '../common/guards/roles.guard.js';
import type { AuthenticatedUser } from '../common/types/authenticated-user.type.js';
import { UserRole } from '../generated/prisma/enums.js';
import { AnchorOperationsService } from './anchor-operations.service.js';
import {
  AnchorOperationDto,
  AnchorOperationsResponseDto,
  ListAnchorOperationsDto,
} from './dto/anchor-operations.dto.js';

@ApiTags('blockchain-operations')
@ApiBearerAuth()
@UseGuards(JwtAuthGuard, RolesGuard)
@Roles(UserRole.ADMIN)
@Controller('blockchain/operations')
export class AnchorOperationsController {
  constructor(private readonly operations: AnchorOperationsService) {}

  @Get()
  @ApiOperation({ summary: 'List blockchain batches needing operational attention (admin only)' })
  @ApiOkResponse({ type: AnchorOperationsResponseDto })
  list(@Query() query: ListAnchorOperationsDto) {
    return this.operations.list(query);
  }

  @Post(':id/check')
  @HttpCode(200)
  @ApiOperation({
    summary: 'Recheck canonical receipt and nonce; does not broadcast a transaction',
  })
  @ApiOkResponse({ type: AnchorOperationDto })
  check(@Param('id', new ParseUUIDPipe()) id: string, @CurrentUser() user: AuthenticatedUser) {
    return this.operations.act(id, user.id);
  }

  @Post(':id/rebroadcast')
  @HttpCode(200)
  @ApiOperation({
    summary: 'Explicit same-hash/nonce/fees retry; may exceed the automatic rebroadcast budget',
  })
  @ApiOkResponse({ type: AnchorOperationDto })
  rebroadcast(
    @Param('id', new ParseUUIDPipe()) id: string,
    @CurrentUser() user: AuthenticatedUser,
  ) {
    return this.operations.act(id, user.id, true);
  }
}
