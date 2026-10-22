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
  networkKey: string | null;
  chainId: bigint | null;
  chainInstanceId?: string | null;
  contractAddress: string | null;
  deploymentId: string | null;
  executorAddress: string | null;
  walletNonce: bigint | null;
  onChainBatchId: bigint | null;
  requiredConfirmations: number;
  observedConfirmations: number;
  blockHash: string | null;
  failureCode: string | null;
  errorMessage: string | null;
  reconciliationAttempts: number;
  createdAt: Date;
  broadcastAt: Date | null;
  submittedAt: Date | null;
  lastCheckedAt: Date | null;
  nextCheckAt: Date | null;
  confirmedAt: Date | null;
  transactionHistory?: unknown;
  missingChecks?: number;
  rebroadcastAttempts?: number;
  lastBroadcastAttemptAt?: Date | null;
  monitorUntil?: Date | null;
  lastReorgAt?: Date | null;
  reorgCount?: number;
}

export interface AnchorResponseTarget {
  contractVersionId: string | null;
  appendixId: string | null;
  finalArtifactId: string | null;
}

export class AnchorBatchResponseDto {
  @ApiProperty({
    description:
      'Whether this historical anchor belongs to the currently configured blockchain deployment.',
  })
  isCurrentDeployment?: boolean;

  @ApiProperty({ format: 'uuid' })
  id!: string;

  @ApiProperty({ enum: ['CONTRACT_VERSION', 'APPENDIX'] })
  targetType!: 'CONTRACT_VERSION' | 'APPENDIX';

  @ApiProperty({ format: 'uuid', nullable: true })
  contractVersionId!: string | null;

  @ApiProperty({ format: 'uuid', nullable: true })
  appendixId!: string | null;

  @ApiProperty({ format: 'uuid', nullable: true })
  finalArtifactId!: string | null;

  @ApiProperty({ example: `0x${'a'.repeat(64)}` })
  merkleRoot!: string;

  @ApiProperty({
    enum: AnchoringStrategy,
    example: AnchoringStrategy.INDIVIDUAL,
  })
  strategy!: AnchoringStrategy;

  @ApiProperty({ enum: AnchorStatus, example: AnchorStatus.SUBMITTED })
  status!: AnchorStatus;

  @ApiProperty({ example: 2 })
  itemCount!: number;

  @ApiProperty({ nullable: true, example: `0x${'b'.repeat(64)}` })
  txHash!: string | null;

  @ApiProperty({ nullable: true, example: '12345' })
  gasUsed!: string | null;

  @ApiProperty({ nullable: true, example: '42' })
  blockNumber!: string | null;

  @ApiProperty({ nullable: true, example: 'polygon-amoy' })
  networkKey!: string | null;

  @ApiProperty({ nullable: true, example: '80002' })
  chainId!: string | null;
  @ApiProperty({
    nullable: true,
    description:
      'Hardhat run/reset identity, null for public chains or unidentified legacy history.',
  })
  chainInstanceId!: string | null;

  @ApiProperty({
    nullable: true,
    example: '0x0000000000000000000000000000000000000010',
  })
  contractAddress!: string | null;

  @ApiProperty({ nullable: true, example: 'contract-registry-v1' })
  deploymentId!: string | null;

  @ApiProperty({
    nullable: true,
    example: '0x0000000000000000000000000000000000000001',
  })
  executorAddress!: string | null;

  @ApiProperty({ nullable: true, example: '7' })
  walletNonce!: string | null;

  @ApiProperty({ nullable: true, example: '12' })
  onChainBatchId!: string | null;

  @ApiProperty({ example: 3 })
  requiredConfirmations!: number;

  @ApiProperty({ example: 1 })
  observedConfirmations!: number;

  @ApiProperty({ nullable: true, example: `0x${'c'.repeat(64)}` })
  blockHash!: string | null;

  @ApiProperty({ nullable: true, example: null })
  failureCode!: string | null;

  @ApiProperty({ nullable: true, example: null })
  errorMessage!: string | null;

  @ApiProperty({ example: 0 })
  reconciliationAttempts!: number;

  @ApiProperty({ format: 'date-time' })
  createdAt!: Date;

  @ApiProperty({ format: 'date-time', nullable: true })
  broadcastAt!: Date | null;

  @ApiProperty({ format: 'date-time', nullable: true })
  submittedAt!: Date | null;

  @ApiProperty({ format: 'date-time', nullable: true })
  lastCheckedAt!: Date | null;

  @ApiProperty({ format: 'date-time', nullable: true })
  nextCheckAt!: Date | null;

  @ApiProperty({ format: 'date-time', nullable: true })
  confirmedAt!: Date | null;

  @ApiProperty({
    type: [Object],
    description: 'Prepared, replacement and reorg history; never includes signed payloads.',
  })
  transactionHistory!: unknown[];
  @ApiProperty()
  missingChecks!: number;
  @ApiProperty()
  rebroadcastAttempts!: number;
  @ApiProperty({ nullable: true, type: String, format: 'date-time' })
  lastBroadcastAttemptAt!: Date | null;
  @ApiProperty({ nullable: true, type: String, format: 'date-time' })
  monitorUntil!: Date | null;
  @ApiProperty({ nullable: true, type: String, format: 'date-time' })
  lastReorgAt!: Date | null;
  @ApiProperty()
  reorgCount!: number;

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
      networkKey: record.networkKey,
      chainId: record.chainId?.toString() ?? null,
      chainInstanceId: record.chainInstanceId ?? null,
      contractAddress: record.contractAddress,
      deploymentId: record.deploymentId,
      executorAddress: record.executorAddress,
      walletNonce: record.walletNonce?.toString() ?? null,
      onChainBatchId: record.onChainBatchId?.toString() ?? null,
      requiredConfirmations: record.requiredConfirmations,
      observedConfirmations: record.observedConfirmations,
      blockHash: record.blockHash,
      failureCode: record.failureCode,
      errorMessage: record.errorMessage,
      reconciliationAttempts: record.reconciliationAttempts,
      createdAt: record.createdAt,
      broadcastAt: record.broadcastAt,
      submittedAt: record.submittedAt,
      lastCheckedAt: record.lastCheckedAt,
      nextCheckAt: record.nextCheckAt,
      confirmedAt: record.confirmedAt,
      transactionHistory: Array.isArray(record.transactionHistory) ? record.transactionHistory : [],
      missingChecks: record.missingChecks ?? 0,
      rebroadcastAttempts: record.rebroadcastAttempts ?? 0,
      lastBroadcastAttemptAt: record.lastBroadcastAttemptAt ?? null,
      monitorUntil: record.monitorUntil ?? null,
      lastReorgAt: record.lastReorgAt ?? null,
      reorgCount: record.reorgCount ?? 0,
    };
  }
}
