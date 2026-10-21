import {
  Body,
  Controller,
  Delete,
  FileTypeValidator,
  Get,
  Headers,
  HttpCode,
  HttpStatus,
  MaxFileSizeValidator,
  Param,
  ParseFilePipe,
  ParseUUIDPipe,
  Post,
  Query,
  Req,
  StreamableFile,
  UnauthorizedException,
  UploadedFile,
  UseGuards,
  UseInterceptors,
} from '@nestjs/common';
import type { Request } from 'express';
import { FileInterceptor } from '@nestjs/platform-express';
import {
  GuestDeclineDto,
  SigningDecisionDto,
} from '../document-lifecycle/dto/lifecycle-action.dto.js';
import {
  ApiBearerAuth,
  ApiBody,
  ApiConsumes,
  ApiCreatedResponse,
  ApiNoContentResponse,
  ApiOkResponse,
  ApiOperation,
  ApiProduces,
  ApiTags,
} from '@nestjs/swagger';
import { CurrentUser } from '../../common/decorators/current-user.decorator.js';
import { JwtAuthGuard } from '../../common/guards/jwt-auth.guard.js';
import type { AuthenticatedUser } from '../../common/types/authenticated-user.type.js';
import { CreateSignerDto } from './dto/create-signer.dto.js';
import {
  GuestSigningTokenResponseDto,
  OtpChallengeResponseDto,
  RequestGuestOtpDto,
  VerifyGuestOtpDto,
} from './dto/guest-otp.dto.js';
import { GuestSignDocumentDto, SignDocumentDto } from './dto/sign-document.dto.js';
import {
  CreateSignerResponseDto,
  InvitationResponseDto,
  PaginatedSigningAssignmentsResponseDto,
  SigningAssignmentSummaryResponseDto,
  SignerResponseDto,
} from './dto/signer-response.dto.js';
import { ListMySigningAssignmentsQueryDto } from './dto/list-my-signing-assignments-query.dto.js';
import { StartContractSigningDto } from './dto/start-contract-signing.dto.js';
import { SignersService } from './signers.service.js';

@ApiTags('contract signers')
@ApiBearerAuth()
@UseGuards(JwtAuthGuard)
@Controller('contracts/:contractId/signers')
export class ContractSignersController {
  constructor(private readonly signersService: SignersService) {}

  @Post()
  @ApiOperation({ summary: 'Add a signer to an owned draft contract' })
  @ApiCreatedResponse({ type: CreateSignerResponseDto })
  create(
    @Param('contractId', new ParseUUIDPipe()) contractId: string,
    @CurrentUser() user: AuthenticatedUser,
    @Body() dto: CreateSignerDto,
  ): Promise<CreateSignerResponseDto> {
    return this.signersService.createForContract(contractId, user.id, dto);
  }

  @Get()
  @ApiOperation({ summary: 'List signers of an owned contract' })
  @ApiOkResponse({ type: [SignerResponseDto] })
  list(
    @Param('contractId', new ParseUUIDPipe()) contractId: string,
    @CurrentUser() user: AuthenticatedUser,
  ): Promise<SignerResponseDto[]> {
    return this.signersService.listForContract(contractId, user.id);
  }
}

@ApiTags('appendix signers')
@ApiBearerAuth()
@UseGuards(JwtAuthGuard)
@Controller('appendices/:appendixId/signers')
export class AppendixSignersController {
  constructor(private readonly signersService: SignersService) {}

  @Post()
  @ApiOperation({ summary: 'Add a signer to an editable draft appendix' })
  @ApiCreatedResponse({ type: CreateSignerResponseDto })
  create(
    @Param('appendixId', new ParseUUIDPipe()) appendixId: string,
    @CurrentUser() user: AuthenticatedUser,
    @Body() dto: CreateSignerDto,
  ): Promise<CreateSignerResponseDto> {
    return this.signersService.createForAppendix(appendixId, user.id, dto);
  }

  @Get()
  @ApiOperation({ summary: 'List signers of an owned appendix' })
  @ApiOkResponse({ type: [SignerResponseDto] })
  list(
    @Param('appendixId', new ParseUUIDPipe()) appendixId: string,
    @CurrentUser() user: AuthenticatedUser,
  ): Promise<SignerResponseDto[]> {
    return this.signersService.listForAppendix(appendixId, user.id);
  }
}

@ApiTags('signing management')
@ApiBearerAuth()
@UseGuards(JwtAuthGuard)
@Controller()
export class SigningManagementController {
  constructor(private readonly signersService: SignersService) {}

  @Post('contracts/:contractId/signing/start')
  @HttpCode(HttpStatus.NO_CONTENT)
  @ApiOperation({ summary: 'Lock a contract draft and open it for signing' })
  @ApiNoContentResponse()
  async startContract(
    @Param('contractId', new ParseUUIDPipe()) contractId: string,
    @CurrentUser() user: AuthenticatedUser,
    @Body() dto: StartContractSigningDto,
  ): Promise<void> {
    await this.signersService.startContractSigning(contractId, user.id, dto.versionId);
  }

  @Post('appendices/:appendixId/signing/start')
  @HttpCode(HttpStatus.NO_CONTENT)
  @ApiOperation({ summary: 'Lock an appendix draft and open it for signing' })
  @ApiNoContentResponse()
  async startAppendix(
    @Param('appendixId', new ParseUUIDPipe()) appendixId: string,
    @CurrentUser() user: AuthenticatedUser,
  ): Promise<void> {
    await this.signersService.startAppendixSigning(appendixId, user.id);
  }
}

@ApiTags('signers')
@ApiBearerAuth()
@UseGuards(JwtAuthGuard)
@Controller('signers')
export class SignersController {
  constructor(private readonly signersService: SignersService) {}

  @Get('me')
  @ApiOperation({ summary: 'List signer rows assigned to the current account' })
  @ApiOkResponse({ type: PaginatedSigningAssignmentsResponseDto })
  listMine(
    @CurrentUser() user: AuthenticatedUser,
    @Query() query: ListMySigningAssignmentsQueryDto,
  ): Promise<PaginatedSigningAssignmentsResponseDto> {
    return this.signersService.listMine(user.id, query);
  }

  @Get('me/summary')
  @ApiOperation({ summary: 'Get aggregate signing assignment counts for the current account' })
  @ApiOkResponse({ type: SigningAssignmentSummaryResponseDto })
  summarizeMine(
    @CurrentUser() user: AuthenticatedUser,
  ): Promise<SigningAssignmentSummaryResponseDto> {
    return this.signersService.summarizeMine(user.id);
  }

  @Get(':id/document')
  @ApiOperation({ summary: 'View the frozen document assigned to the current signer account' })
  @ApiProduces('application/pdf', 'image/png', 'image/jpeg')
  @ApiOkResponse({ schema: { type: 'string', format: 'binary' } })
  async viewDocument(
    @Param('id', new ParseUUIDPipe()) id: string,
    @CurrentUser() user: AuthenticatedUser,
  ): Promise<StreamableFile> {
    const file = await this.signersService.getRegisteredSigningDocument(id, user.id);
    return new StreamableFile(file.buffer, {
      type: file.mimeType,
      disposition: `inline; filename=${file.fileName}`,
    });
  }

  @Post(':id/invitation')
  @ApiOperation({
    summary: 'Replace the one-time invitation of an owned guest signer',
  })
  @ApiCreatedResponse({ type: InvitationResponseDto })
  renewInvitation(
    @Param('id', new ParseUUIDPipe()) id: string,
    @CurrentUser() user: AuthenticatedUser,
  ): Promise<InvitationResponseDto> {
    return this.signersService.renewInvitation(id, user.id);
  }

  @Post(':id/sign')
  @UseInterceptors(FileInterceptor('signature'))
  @ApiOperation({
    summary: 'Sign as the registered account assigned to this signer row',
  })
  @ApiConsumes('multipart/form-data')
  @ApiBody({
    schema: {
      type: 'object',
      required: ['signature', 'consent'],
      properties: {
        signature: { type: 'string', format: 'binary' },
        consent: { type: 'boolean', example: true },
      },
    },
  })
  @ApiOkResponse({ type: SignerResponseDto })
  sign(
    @Param('id', new ParseUUIDPipe()) id: string,
    @CurrentUser() user: AuthenticatedUser,
    @Body() dto: SignDocumentDto,
    @Req() request: Request,
    @UploadedFile(
      new ParseFilePipe({
        validators: [
          new MaxFileSizeValidator({ maxSize: 5 * 1024 * 1024 }),
          new FileTypeValidator({ fileType: /^image\/(jpeg|png)$/ }),
        ],
      }),
    )
    file: Express.Multer.File,
  ): Promise<SignerResponseDto> {
    return this.signersService.signAsRegistered(id, user.id, dto, file, {
      ipAddress: request.ip ?? request.socket.remoteAddress ?? null,
      userAgent: request.get('user-agent') ?? null,
    });
  }

  @Post(':id/decline')
  @HttpCode(HttpStatus.OK)
  @ApiOkResponse({ type: SignerResponseDto })
  decline(
    @Param('id', new ParseUUIDPipe()) id: string,
    @CurrentUser() user: AuthenticatedUser,
    @Body() dto: SigningDecisionDto,
  ): Promise<SignerResponseDto> {
    return this.signersService.declineAsRegistered(id, user.id, dto.reason);
  }

  @Delete(':id')
  @HttpCode(HttpStatus.NO_CONTENT)
  @ApiOperation({
    summary: 'Remove a pending signer from an owned draft document',
  })
  @ApiNoContentResponse()
  async remove(
    @Param('id', new ParseUUIDPipe()) id: string,
    @CurrentUser() user: AuthenticatedUser,
  ): Promise<void> {
    await this.signersService.remove(id, user.id);
  }
}

@ApiTags('guest signing')
@Controller('guest-signing')
export class GuestSigningController {
  constructor(private readonly signersService: SignersService) {}

  @Post('signers/:id/decline')
  @HttpCode(HttpStatus.OK)
  @ApiOkResponse({ type: SignerResponseDto })
  decline(
    @Param('id', new ParseUUIDPipe()) id: string,
    @Body() dto: GuestDeclineDto,
  ): Promise<SignerResponseDto> {
    return this.signersService.declineAsGuest(id, dto.guestSigningToken, dto.reason);
  }

  @Post('otp/request')
  @HttpCode(HttpStatus.OK)
  @ApiOperation({
    summary: 'Request a short-lived OTP using a guest invitation',
  })
  @ApiOkResponse({ type: OtpChallengeResponseDto })
  requestOtp(@Body() dto: RequestGuestOtpDto): Promise<OtpChallengeResponseDto> {
    return this.signersService.requestGuestOtp(dto);
  }

  @Post('otp/verify')
  @HttpCode(HttpStatus.OK)
  @ApiOperation({
    summary: 'Verify a guest OTP and receive a scoped signing token',
  })
  @ApiOkResponse({ type: GuestSigningTokenResponseDto })
  verifyOtp(@Body() dto: VerifyGuestOtpDto): Promise<GuestSigningTokenResponseDto> {
    return this.signersService.verifyGuestOtp(dto);
  }

  @Post('signers/:id/sign')
  @HttpCode(HttpStatus.OK)
  @UseInterceptors(FileInterceptor('signature'))
  @ApiOperation({
    summary: 'Sign with a verified, narrowly scoped guest token',
  })
  @ApiConsumes('multipart/form-data')
  @ApiBody({
    schema: {
      type: 'object',
      required: ['signature', 'guestSigningToken', 'consent'],
      properties: {
        signature: { type: 'string', format: 'binary' },
        guestSigningToken: { type: 'string' },
        consent: { type: 'boolean', example: true },
      },
    },
  })
  @ApiOkResponse({ type: SignerResponseDto })
  sign(
    @Param('id', new ParseUUIDPipe()) id: string,
    @Body() dto: GuestSignDocumentDto,
    @Req() request: Request,
    @UploadedFile(
      new ParseFilePipe({
        validators: [
          new MaxFileSizeValidator({ maxSize: 5 * 1024 * 1024 }),
          new FileTypeValidator({ fileType: /^image\/(jpeg|png)$/ }),
        ],
      }),
    )
    file: Express.Multer.File,
  ): Promise<SignerResponseDto> {
    return this.signersService.signAsGuest(id, dto, file, {
      ipAddress: request.ip ?? request.socket.remoteAddress ?? null,
      userAgent: request.get('user-agent') ?? null,
    });
  }

  @Get('signers/:id/document')
  @ApiOperation({ summary: 'View the document authorized by a scoped guest signing token' })
  @ApiProduces('application/pdf', 'image/png', 'image/jpeg')
  @ApiOkResponse({ schema: { type: 'string', format: 'binary' } })
  async viewDocument(
    @Param('id', new ParseUUIDPipe()) id: string,
    @Headers('authorization') authorization?: string,
  ): Promise<StreamableFile> {
    const guestSigningToken = authorization?.match(/^Bearer\s+(.+)$/i)?.[1];
    if (!guestSigningToken) {
      throw new UnauthorizedException({
        message: 'A guest signing token is required.',
        code: 'GUEST_SIGNING_TOKEN_INVALID',
      });
    }
    const file = await this.signersService.getGuestSigningDocument(id, guestSigningToken);
    return new StreamableFile(file.buffer, {
      type: file.mimeType,
      disposition: `inline; filename=${file.fileName}`,
    });
  }
}
