import { ApiProperty, ApiPropertyOptional } from '@nestjs/swagger';
import { Transform } from 'class-transformer';
import {
  IsDateString,
  IsOptional,
  IsString,
  IsUrl,
  Length,
  Matches,
  MaxLength,
} from 'class-validator';

export class CreateAppendixDto {
  @ApiProperty({ minLength: 1, maxLength: 100, example: 'APP-001' })
  @Transform(({ value }: { value: unknown }) =>
    typeof value === 'string' ? value.trim().toUpperCase() : value,
  )
  @IsString()
  @Length(1, 100)
  code!: string;

  @ApiProperty({ minLength: 2, maxLength: 500 })
  @IsString()
  @Length(2, 500)
  title!: string;

  @ApiProperty({ format: 'uri', maxLength: 2048 })
  @IsString()
  @IsUrl({ protocols: ['http', 'https'], require_protocol: true })
  @MaxLength(2048)
  fileUrl!: string;

  @ApiProperty({ example: '0x0123456789abcdef0123456789abcdef0123456789abcdef0123456789abcdef' })
  @Transform(({ value }: { value: unknown }) =>
    typeof value === 'string' ? value.trim().toLowerCase() : value,
  )
  @Matches(/^0x[0-9a-f]{64}$/, {
    message: 'fileHash must be a 0x-prefixed lowercase SHA-256 hash',
  })
  fileHash!: string;

  @ApiPropertyOptional({ format: 'date' })
  @IsOptional()
  @IsDateString({ strict: true })
  effectiveDate?: string;
}
