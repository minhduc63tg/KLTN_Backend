import { ApiPropertyOptional } from '@nestjs/swagger';
import { IsDateString, IsOptional, IsString, IsUUID, Length, ValidateIf } from 'class-validator';

export class UpdateContractDto {
  @ApiPropertyOptional({ minLength: 2, maxLength: 500 })
  @ValidateIf((_object, value) => value !== undefined)
  @IsString()
  @Length(2, 500)
  title?: string;

  @ApiPropertyOptional({ format: 'uuid', nullable: true })
  @IsOptional()
  @ValidateIf((_object, value) => value !== null)
  @IsUUID()
  partnerId?: string | null;

  @ApiPropertyOptional({ format: 'date', nullable: true })
  @IsOptional()
  @ValidateIf((_object, value) => value !== null)
  @IsDateString({ strict: true })
  effectiveDate?: string | null;

  @ApiPropertyOptional({ format: 'date', nullable: true })
  @IsOptional()
  @ValidateIf((_object, value) => value !== null)
  @IsDateString({ strict: true })
  expiryDate?: string | null;
}
