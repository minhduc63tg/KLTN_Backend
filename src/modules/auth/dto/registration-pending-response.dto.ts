import { ApiProperty } from '@nestjs/swagger';

export class RegistrationPendingResponseDto {
  @ApiProperty({ example: 'Verification code sent to your email.' })
  message!: string;

  @ApiProperty()
  expiresAt!: Date;

  @ApiProperty({ description: 'Earliest time another registration OTP can be requested.' })
  resendAvailableAt!: Date;
}
