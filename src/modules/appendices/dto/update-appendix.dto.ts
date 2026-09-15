import { ApiPropertyOptional } from '@nestjs/swagger';
import { Transform } from 'class-transformer';
import { IsDateString, IsString, Length, ValidateIf } from 'class-validator';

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

  @ApiPropertyOptional({ format: 'date', nullable: true })
  @Transform(({ value }: { value: unknown }) => (value === '' ? null : value))
  @ValidateIf((_object, value) => value !== undefined && value !== null)
  @IsDateString({ strict: true })
  effectiveDate?: string | null;
}
