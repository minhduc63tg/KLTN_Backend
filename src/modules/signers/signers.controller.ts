import {
  Body,
  Controller,
  Delete,
  Get,
  HttpCode,
  HttpStatus,
  Param,
  ParseUUIDPipe,
  Post,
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
  SignerResponseDto,
} from './dto/signer-response.dto.js';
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
  @ApiOperation({ summary: 'Add a signer to an owned draft appendix' })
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
  ): Promise<void> {
    await this.signersService.startContractSigning(contractId, user.id);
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
  @ApiOkResponse({ type: [SignerResponseDto] })
  listMine(@CurrentUser() user: AuthenticatedUser): Promise<SignerResponseDto[]> {
    return this.signersService.listMine(user.id);
  }

  @Post(':id/invitation')
  @ApiOperation({ summary: 'Replace the one-time invitation of an owned guest signer' })
  @ApiCreatedResponse({ type: InvitationResponseDto })
  renewInvitation(
    @Param('id', new ParseUUIDPipe()) id: string,
    @CurrentUser() user: AuthenticatedUser,
  ): Promise<InvitationResponseDto> {
    return this.signersService.renewInvitation(id, user.id);
  }

  @Post(':id/sign')
  @ApiOperation({ summary: 'Sign as the registered account assigned to this signer row' })
  @ApiOkResponse({ type: SignerResponseDto })
  sign(
    @Param('id', new ParseUUIDPipe()) id: string,
    @CurrentUser() user: AuthenticatedUser,
    @Body() dto: SignDocumentDto,
  ): Promise<SignerResponseDto> {
    return this.signersService.signAsRegistered(id, user.id, dto);
  }

  @Delete(':id')
  @HttpCode(HttpStatus.NO_CONTENT)
  @ApiOperation({ summary: 'Remove a pending signer from an owned draft document' })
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

  @Post('otp/request')
  @HttpCode(HttpStatus.OK)
  @ApiOperation({ summary: 'Request a short-lived OTP using a guest invitation' })
  @ApiOkResponse({ type: OtpChallengeResponseDto })
  requestOtp(@Body() dto: RequestGuestOtpDto): Promise<OtpChallengeResponseDto> {
    return this.signersService.requestGuestOtp(dto);
  }

  @Post('otp/verify')
  @HttpCode(HttpStatus.OK)
  @ApiOperation({ summary: 'Verify a guest OTP and receive a scoped signing token' })
  @ApiOkResponse({ type: GuestSigningTokenResponseDto })
  verifyOtp(@Body() dto: VerifyGuestOtpDto): Promise<GuestSigningTokenResponseDto> {
    return this.signersService.verifyGuestOtp(dto);
  }

  @Post('signers/:id/sign')
  @HttpCode(HttpStatus.OK)
  @ApiOperation({ summary: 'Sign with a verified, narrowly scoped guest token' })
  @ApiOkResponse({ type: SignerResponseDto })
  sign(
    @Param('id', new ParseUUIDPipe()) id: string,
    @Body() dto: GuestSignDocumentDto,
  ): Promise<SignerResponseDto> {
    return this.signersService.signAsGuest(id, dto);
  }
}
