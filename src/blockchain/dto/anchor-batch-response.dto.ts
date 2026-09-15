import { ApiProperty } from '@nestjs/swagger';
import { AnchorStatus, AnchoringStrategy } from '../../generated/prisma/enums.js';

interface AnchorBatchRecord {
  id: string;
  merkleRoot: string | null;
  txHash: string | null;
  strategy: AnchoringStrategy;
  status: AnchorStatus;
  itemCount: number;
  gasUsed: bigint | null;
  blockNumber: bigint | null;
  createdAt: Date;
  submittedAt: Date | null;
  confirmedAt: Date | null;
}

export interface AnchorResponseTarget {
  contractVersionId: string | null;
  appendixId: string | null;
  finalArtifactId: string;
}

export class AnchorBatchResponseDto {
  @ApiProperty({ format: 'uuid' })
  id!: string;

  @ApiProperty({ enum: ['CONTRACT_VERSION', 'APPENDIX'] })
  targetType!: 'CONTRACT_VERSION' | 'APPENDIX';

  @ApiProperty({ format: 'uuid', nullable: true })
  contractVersionId!: string | null;

  @ApiProperty({ format: 'uuid', nullable: true })
  appendixId!: string | null;

  @ApiProperty({ format: 'uuid' })
  finalArtifactId!: string;

  @ApiProperty({ example: `0x${'a'.repeat(64)}` })
  merkleRoot!: string;

  @ApiProperty({
    enum: AnchoringStrategy,
    example: AnchoringStrategy.INDIVIDUAL,
  })
  strategy!: AnchoringStrategy;

  @ApiProperty({ enum: AnchorStatus, example: AnchorStatus.CONFIRMED })
  status!: AnchorStatus;

  @ApiProperty({ example: 1 })
  itemCount!: number;

  @ApiProperty({ nullable: true, example: `0x${'b'.repeat(64)}` })
  txHash!: string | null;

  @ApiProperty({ nullable: true, example: '12345' })
  gasUsed!: string | null;

  @ApiProperty({ nullable: true, example: '42' })
  blockNumber!: string | null;

  @ApiProperty({ format: 'date-time' })
  createdAt!: Date;

  @ApiProperty({ format: 'date-time', nullable: true })
  submittedAt!: Date | null;

  @ApiProperty({ format: 'date-time', nullable: true })
  confirmedAt!: Date | null;

  static fromRecord(
    record: AnchorBatchRecord,
    target: AnchorResponseTarget,
  ): AnchorBatchResponseDto {
    if (!record.merkleRoot) {
      throw new Error('A persisted anchor batch must have a Merkle root.');
    }

    return {
      id: record.id,
      targetType: target.contractVersionId ? 'CONTRACT_VERSION' : 'APPENDIX',
      contractVersionId: target.contractVersionId,
      appendixId: target.appendixId,
      finalArtifactId: target.finalArtifactId,
      merkleRoot: record.merkleRoot,
      strategy: record.strategy,
      status: record.status,
      itemCount: record.itemCount,
      txHash: record.txHash,
      gasUsed: record.gasUsed?.toString() ?? null,
      blockNumber: record.blockNumber?.toString() ?? null,
      createdAt: record.createdAt,
      submittedAt: record.submittedAt,
      confirmedAt: record.confirmedAt,
    };
  }
}
