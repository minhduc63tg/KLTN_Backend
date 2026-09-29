import { ApiProperty, ApiPropertyOptional } from '@nestjs/swagger';
import { AppendixStatus, FinalizationStatus } from '../../../generated/prisma/enums.js';

export interface AppendixRecord {
  id: string;
  contractId: string;
  code: string;
  title: string;
  status: AppendixStatus;
  fileUrl: string;
  fileHash: string;
  effectiveDate: Date | null;
  finalizationStatus: FinalizationStatus;
  finalizationAttempts: number;
  finalizationError: string | null;
  createdBy: string;
  createdAt: Date;
  updatedAt: Date;
}

export class AppendixResponseDto {
  @ApiProperty({ format: 'uuid' })
  id!: string;

  @ApiProperty({ format: 'uuid' })
  contractId!: string;

  @ApiProperty()
  code!: string;

  @ApiProperty()
  title!: string;

  @ApiProperty({ enum: AppendixStatus })
  status!: AppendixStatus;

  @ApiProperty({ format: 'uri' })
  fileUrl!: string;

  @ApiProperty()
  fileHash!: string;

  @ApiPropertyOptional({ format: 'date', nullable: true })
  effectiveDate!: Date | null;

  @ApiProperty({ enum: FinalizationStatus })
  finalizationStatus!: FinalizationStatus;

  @ApiProperty()
  finalizationAttempts!: number;

  @ApiPropertyOptional({ nullable: true })
  finalizationError!: string | null;

  @ApiProperty({ format: 'uuid' })
  createdBy!: string;

  @ApiProperty({ format: 'date-time' })
  createdAt!: Date;

  @ApiProperty({ format: 'date-time' })
  updatedAt!: Date;

  static fromRecord(appendix: AppendixRecord): AppendixResponseDto {
    return Object.assign(new AppendixResponseDto(), {
      id: appendix.id,
      contractId: appendix.contractId,
      code: appendix.code,
      title: appendix.title,
      status: appendix.status,
      fileUrl: appendix.fileUrl,
      fileHash: appendix.fileHash,
      effectiveDate: appendix.effectiveDate,
      finalizationStatus: appendix.finalizationStatus,
      finalizationAttempts: appendix.finalizationAttempts,
      finalizationError: appendix.finalizationError,
      createdBy: appendix.createdBy,
      createdAt: appendix.createdAt,
      updatedAt: appendix.updatedAt,
    });
  }
}

export class PaginatedAppendicesResponseDto {
  @ApiProperty({ type: [AppendixResponseDto] })
  data!: AppendixResponseDto[];

  @ApiProperty()
  page!: number;

  @ApiProperty()
  limit!: number;

  @ApiProperty()
  total!: number;

  @ApiProperty()
  totalPages!: number;
}
