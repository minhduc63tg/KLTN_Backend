import { ApiProperty, ApiPropertyOptional } from '@nestjs/swagger';
import { IsString, Length, Matches, MaxLength } from 'class-validator';
import { SigningDocumentResponseDto } from './signer-response.dto.js';

export class RequestGuestOtpDto {
  @ApiProperty({ description: 'Opaque token from the signing invitation link' })
  @IsString()
  @Length(32, 256)
  invitationToken!: string;
}

export class VerifyGuestOtpDto extends RequestGuestOtpDto {
  @ApiProperty({ example: '123456' })
  @IsString()
  @Matches(/^\d{6}$/, { message: 'otp must contain exactly 6 digits' })
  otp!: string;
}

export class OtpChallengeResponseDto {
  @ApiProperty({ format: 'date-time' })
  expiresAt!: Date;

  @ApiPropertyOptional({
    description: 'Only returned when OTP_EXPOSE_IN_RESPONSE=true outside production',
  })
  developmentOtp?: string;
}

export class GuestSigningTokenResponseDto {
  @ApiProperty()
  guestSigningToken!: string;

  @ApiProperty({ format: 'date-time' })
  expiresAt!: Date;

  @ApiProperty({ format: 'uuid' })
  signerId!: string;

  @ApiProperty({ format: 'uuid' })
  contractId!: string;

  @ApiPropertyOptional({ format: 'uuid', nullable: true })
  appendixId!: string | null;

  @ApiProperty({ type: SigningDocumentResponseDto })
  document!: SigningDocumentResponseDto;
}
