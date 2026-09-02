import { ApiPropertyOptional } from '@nestjs/swagger';
import { Type } from 'class-transformer';
import { IsEnum, IsInt, IsOptional, IsString, Max, MaxLength, Min } from 'class-validator';
import { AppendixStatus } from '../../../generated/prisma/enums.js';

export class ListAppendicesQueryDto {
  @ApiPropertyOptional({ default: 1, minimum: 1 })
  @Type(() => Number)
  @IsInt()
  @Min(1)
  page = 1;

  @ApiPropertyOptional({ default: 20, minimum: 1, maximum: 100 })
  @Type(() => Number)
  @IsInt()
  @Min(1)
  @Max(100)
  limit = 20;

  @ApiPropertyOptional({ enum: AppendixStatus })
  @IsOptional()
  @IsEnum(AppendixStatus)
  status?: AppendixStatus;

  @ApiPropertyOptional({ description: 'Case-insensitive appendix code or title search' })
  @IsOptional()
  @IsString()
  @MaxLength(500)
  search?: string;
}
