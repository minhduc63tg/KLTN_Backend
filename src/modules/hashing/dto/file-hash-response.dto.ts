import { ApiProperty } from '@nestjs/swagger';

export class FileHashResponseDto {
  @ApiProperty({ example: 'contract.pdf' })
  fileName!: string;

  @ApiProperty({ example: 'application/pdf' })
  mimeType!: string;

  @ApiProperty({ example: 102400 })
  size!: number;

  @ApiProperty({ example: '0x0123456789abcdef0123456789abcdef0123456789abcdef0123456789abcdef' })
  fileHash!: string;
}
