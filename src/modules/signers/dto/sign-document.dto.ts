import { ApiProperty } from '@nestjs/swagger';
import { IsString, MaxLength } from 'class-validator';

export class GuestSignDocumentDto {
  @ApiProperty({ description: 'Short-lived token returned after successful OTP verification' })
  @IsString()
  @MaxLength(4096)
  guestSigningToken!: string;
}
