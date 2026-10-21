import { ApiProperty, ApiPropertyOptional } from '@nestjs/swagger';
import { ContractStatus, FinalizationStatus } from '../../../generated/prisma/enums.js';

interface ContractPartnerRecord {
  id: string;
  name: string;
  email: string | null;
}

export interface ContractRecord {
  archivedAt?: Date | null;
  closedAt?: Date | null;
  closureReason?: string | null;
  id: string;
  code: string;
  title: string;
  status: ContractStatus;
  partnerId: string | null;
  createdBy: string;
  signingVersionId: string | null;
  effectiveDate: Date | null;
  expiryDate: Date | null;
  extractedData?: unknown | null;
  finalizationStatus: FinalizationStatus;
  finalizationAttempts: number;
  finalizationError: string | null;
  createdAt: Date;
  updatedAt: Date;
  partner: ContractPartnerRecord | null;
  _count: { versions: number; appendices: number };
}

export class ContractPartnerDto {
  @ApiProperty({ format: 'uuid' })
  id!: string;

  @ApiProperty()
  name!: string;

  @ApiPropertyOptional({ format: 'email', nullable: true })
  email!: string | null;
}

export class ContractResponseDto {
  @ApiPropertyOptional({ format: 'date-time', nullable: true })
  archivedAt!: Date | null;
  @ApiPropertyOptional({ format: 'date-time', nullable: true })
  closedAt!: Date | null;
  @ApiPropertyOptional({ nullable: true })
  closureReason!: string | null;
  @ApiProperty({ format: 'uuid' })
  id!: string;

  @ApiProperty()
  code!: string;

  @ApiProperty()
  title!: string;

  @ApiProperty({ enum: ContractStatus })
  status!: ContractStatus;

  @ApiPropertyOptional({ format: 'uuid', nullable: true })
  partnerId!: string | null;

  @ApiProperty({ format: 'uuid' })
  createdBy!: string;

  @ApiPropertyOptional({ format: 'uuid', nullable: true })
  signingVersionId!: string | null;

  @ApiPropertyOptional({ format: 'date', nullable: true })
  effectiveDate!: Date | null;

  @ApiPropertyOptional({ format: 'date', nullable: true })
  expiryDate!: Date | null;

  @ApiPropertyOptional({ type: 'object', nullable: true, additionalProperties: true })
  extractedData!: unknown | null;

  @ApiProperty({ enum: FinalizationStatus })
  finalizationStatus!: FinalizationStatus;

  @ApiProperty()
  finalizationAttempts!: number;

  @ApiPropertyOptional({ nullable: true })
  finalizationError!: string | null;

  @ApiPropertyOptional({ type: ContractPartnerDto, nullable: true })
  partner!: ContractPartnerDto | null;

  @ApiProperty()
  versionCount!: number;

  @ApiProperty()
  appendixCount!: number;

  @ApiProperty({ format: 'date-time' })
  createdAt!: Date;

  @ApiProperty({ format: 'date-time' })
  updatedAt!: Date;

  static fromRecord(contract: ContractRecord): ContractResponseDto {
    return Object.assign(new ContractResponseDto(), {
      id: contract.id,
      archivedAt: contract.archivedAt ?? null,
      closedAt: contract.closedAt ?? null,
      closureReason: contract.closureReason ?? null,
      code: contract.code,
      title: contract.title,
      status: contract.status,
      partnerId: contract.partnerId,
      createdBy: contract.createdBy,
      signingVersionId: contract.signingVersionId,
      effectiveDate: contract.effectiveDate,
      expiryDate: contract.expiryDate,
      extractedData: contract.extractedData ?? null,
      finalizationStatus: contract.finalizationStatus,
      finalizationAttempts: contract.finalizationAttempts,
      finalizationError: contract.finalizationError,
      partner: contract.partner,
      versionCount: contract._count.versions,
      appendixCount: contract._count.appendices,
      createdAt: contract.createdAt,
      updatedAt: contract.updatedAt,
    });
  }
}

export class PaginatedContractsResponseDto {
  @ApiProperty({ type: [ContractResponseDto] })
  data!: ContractResponseDto[];

  @ApiProperty()
  page!: number;

  @ApiProperty()
  limit!: number;

  @ApiProperty()
  total!: number;

  @ApiProperty()
  totalPages!: number;
}
