import { ApiProperty } from '@nestjs/swagger';
import { IsString, IsUrl, MaxLength } from 'class-validator';

export class SignDocumentDto {
  @ApiProperty({ format: 'uri', description: 'Reference to an externally stored signature image' })
  @IsString()
  @IsUrl({ protocols: ['http', 'https'], require_protocol: true })
  @MaxLength(2048)
  signatureImageUrl!: string;
}

export class GuestSignDocumentDto extends SignDocumentDto {
  @ApiProperty({ description: 'Short-lived token returned after successful OTP verification' })
  @IsString()
  @MaxLength(4096)
  guestSigningToken!: string;
}
