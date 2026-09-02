import { ApiProperty, ApiPropertyOptional } from '@nestjs/swagger';
import { Transform } from 'class-transformer';
import { IsOptional, IsString, IsUrl, Matches, MaxLength } from 'class-validator';

export class CreateContractVersionDto {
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

  @ApiPropertyOptional({ maxLength: 1000 })
  @IsOptional()
  @IsString()
  @MaxLength(1000)
  changeNote?: string;
}
