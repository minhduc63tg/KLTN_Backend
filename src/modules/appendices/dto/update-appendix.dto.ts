import { ApiPropertyOptional } from '@nestjs/swagger';
import { Transform } from 'class-transformer';
import {
  IsDateString,
  IsString,
  IsUrl,
  Length,
  Matches,
  MaxLength,
  ValidateIf,
} from 'class-validator';

export class UpdateAppendixDto {
  @ApiPropertyOptional({ minLength: 1, maxLength: 100 })
  @Transform(({ value }: { value: unknown }) =>
    typeof value === 'string' ? value.trim().toUpperCase() : value,
  )
  @ValidateIf((_object, value) => value !== undefined)
  @IsString()
  @Length(1, 100)
  code?: string;

  @ApiPropertyOptional({ minLength: 2, maxLength: 500 })
  @ValidateIf((_object, value) => value !== undefined)
  @IsString()
  @Length(2, 500)
  title?: string;

  @ApiPropertyOptional({ format: 'uri', maxLength: 2048 })
  @ValidateIf((_object, value) => value !== undefined)
  @IsString()
  @IsUrl({ protocols: ['http', 'https'], require_protocol: true })
  @MaxLength(2048)
  fileUrl?: string;

  @ApiPropertyOptional()
  @Transform(({ value }: { value: unknown }) =>
    typeof value === 'string' ? value.trim().toLowerCase() : value,
  )
  @ValidateIf((_object, value) => value !== undefined)
  @Matches(/^0x[0-9a-f]{64}$/, {
    message: 'fileHash must be a 0x-prefixed lowercase SHA-256 hash',
  })
  fileHash?: string;

  @ApiPropertyOptional({ format: 'date', nullable: true })
  @ValidateIf((_object, value) => value !== undefined && value !== null)
  @IsDateString({ strict: true })
  effectiveDate?: string | null;
}
