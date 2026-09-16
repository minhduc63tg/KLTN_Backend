import { ApiPropertyOptional } from '@nestjs/swagger';
import { IsBoolean, IsOptional } from 'class-validator';

export class ExtractContractDto {
  @ApiPropertyOptional({
    default: false,
    description: 'Run Gemini again even when this exact version hash was already extracted.',
  })
  @IsOptional()
  @IsBoolean()
  refresh?: boolean;
}
