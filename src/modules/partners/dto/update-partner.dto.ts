import { ApiPropertyOptional } from '@nestjs/swagger';
import { Transform } from 'class-transformer';
import { IsEmail, IsString, Length, Matches, MaxLength, ValidateIf } from 'class-validator';

export class UpdatePartnerDto {
  @ApiPropertyOptional({ minLength: 2, maxLength: 255 })
  @ValidateIf((_object, value) => value !== undefined)
  @IsString()
  @Length(2, 255)
  name?: string;

  @ApiPropertyOptional({ format: 'email', maxLength: 320, nullable: true })
  @Transform(({ value }: { value: unknown }) =>
    typeof value === 'string' ? value.trim().toLowerCase() : value,
  )
  @ValidateIf((_object, value) => value !== undefined && value !== null)
  @IsEmail()
  @MaxLength(320)
  email?: string | null;

  @ApiPropertyOptional({ maxLength: 30, nullable: true })
  @ValidateIf((_object, value) => value !== undefined && value !== null)
  @IsString()
  @MaxLength(30)
  @Matches(/^\+?[0-9][0-9 .()-]{6,29}$/, {
    message: 'phone must be a valid phone number',
  })
  phone?: string | null;

  @ApiPropertyOptional({ maxLength: 500, nullable: true })
  @ValidateIf((_object, value) => value !== undefined && value !== null)
  @IsString()
  @MaxLength(500)
  address?: string | null;
}
