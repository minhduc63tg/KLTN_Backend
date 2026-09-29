import { ApiProperty, ApiPropertyOptional } from '@nestjs/swagger';

export interface ContractVersionRecord {
  id: string;
  contractId: string;
  versionNumber: number;
  fileUrl: string;
  fileHash: string;
  extractedData: unknown | null;
  changeNote: string | null;
  createdBy: string;
  createdAt: Date;
}

export class ContractVersionResponseDto {
  @ApiProperty({ format: 'uuid' })
  id!: string;

  @ApiProperty({ format: 'uuid' })
  contractId!: string;

  @ApiProperty({ minimum: 1 })
  versionNumber!: number;

  @ApiProperty({ format: 'uri' })
  fileUrl!: string;

  @ApiProperty()
  fileHash!: string;

  @ApiPropertyOptional({ nullable: true, type: Object })
  extractedData!: unknown | null;

  @ApiPropertyOptional({ nullable: true })
  changeNote!: string | null;

  @ApiProperty({ format: 'uuid' })
  createdBy!: string;

  @ApiProperty({ format: 'date-time' })
  createdAt!: Date;

  static fromRecord(version: ContractVersionRecord): ContractVersionResponseDto {
    return Object.assign(new ContractVersionResponseDto(), {
      id: version.id,
      contractId: version.contractId,
      versionNumber: version.versionNumber,
      fileUrl: version.fileUrl,
      fileHash: version.fileHash,
      extractedData: version.extractedData,
      changeNote: version.changeNote,
      createdBy: version.createdBy,
      createdAt: version.createdAt,
    });
  }
}
