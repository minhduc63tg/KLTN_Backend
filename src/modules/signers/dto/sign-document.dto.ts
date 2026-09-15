import { ApiProperty } from '@nestjs/swagger';
import { Transform } from 'class-transformer';
import { Equals, IsBoolean, IsString, MaxLength } from 'class-validator';

export class SignDocumentDto {
  @ApiProperty({
    example: true,
    description: 'Explicit consent to bind this signature to the frozen document bytes',
  })
  @Transform(({ value }: { value: unknown }) => value === true || value === 'true')
  @IsBoolean()
  @Equals(true, { message: 'consent must be explicitly accepted' })
  consent!: true;
}

export class GuestSignDocumentDto extends SignDocumentDto {
  @ApiProperty({
    description: 'Short-lived token returned after successful OTP verification',
  })
  @IsString()
  @MaxLength(4096)
  guestSigningToken!: string;
}
