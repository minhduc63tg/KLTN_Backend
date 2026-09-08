import { ApiProperty } from '@nestjs/swagger';

export class RegistrationPendingResponseDto {
  @ApiProperty({ example: 'Verification code sent to your email.' })
  message!: string;

  @ApiProperty()
  expiresAt!: Date;
}