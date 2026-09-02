import { ApiProperty, ApiPropertyOptional } from '@nestjs/swagger';
import { Transform } from 'class-transformer';
import { IsDateString, IsOptional, IsString, IsUUID, Length, MaxLength } from 'class-validator';

export class CreateContractDto {
  @ApiProperty({ minLength: 1, maxLength: 100, example: 'CTR-2026-001' })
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

  @ApiPropertyOptional({ format: 'uuid' })
  @IsOptional()
  @IsUUID()
  partnerId?: string;

  @ApiPropertyOptional({ format: 'date', example: '2026-09-02' })
  @IsOptional()
  @IsDateString({ strict: true })
  effectiveDate?: string;

  @ApiPropertyOptional({ format: 'date', example: '2027-09-01' })
  @IsOptional()
  @IsDateString({ strict: true })
  expiryDate?: string;
}
