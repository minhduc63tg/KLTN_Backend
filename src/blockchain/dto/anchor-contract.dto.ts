import { ApiProperty } from '@nestjs/swagger';
import { IsUUID } from 'class-validator';

export class AnchorContractDto {
  @ApiProperty({ format: 'uuid' })
  @IsUUID()
  contractId!: string;
}
