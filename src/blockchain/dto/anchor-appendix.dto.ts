import { ApiProperty } from '@nestjs/swagger';
import { IsUUID } from 'class-validator';

export class AnchorAppendixDto {
  @ApiProperty({ format: 'uuid' })
  @IsUUID()
  appendixId!: string;
}
