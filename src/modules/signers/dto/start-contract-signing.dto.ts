import { ApiProperty } from '@nestjs/swagger';
import { IsUUID } from 'class-validator';

export class StartContractSigningDto {
  @ApiProperty({
    format: 'uuid',
    description: 'Exact contract version that every signer will sign',
  })
  @IsUUID()
  versionId!: string;
}
