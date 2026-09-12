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

export class AnchorBatchResponseDto {
  @ApiProperty({ format: 'uuid' })
  id!: string;

  @ApiProperty({ format: 'uuid' })
  contractVersionId!: string;

  @ApiProperty({ example: `0x${'a'.repeat(64)}` })
  merkleRoot!: string;

  @ApiProperty({ enum: AnchoringStrategy, example: AnchoringStrategy.INDIVIDUAL })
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

  static fromRecord(record: AnchorBatchRecord, contractVersionId: string): AnchorBatchResponseDto {
    if (!record.merkleRoot) {
      throw new Error('A persisted anchor batch must have a Merkle root.');
    }

    return {
      id: record.id,
      contractVersionId,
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
