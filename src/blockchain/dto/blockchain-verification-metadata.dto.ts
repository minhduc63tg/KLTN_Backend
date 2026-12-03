import { ApiProperty } from '@nestjs/swagger';

export const blockchainVerificationStatuses = [
  'VERIFIED',
  'TRANSACTION_NOT_FOUND',
  'NETWORK_MISMATCH',
  'DEPLOYMENT_MISMATCH',
  'TRANSACTION_REVERTED',
  'PENDING_CONFIRMATIONS',
  'EVIDENCE_MISMATCH',
  'EXECUTOR_MISMATCH',
] as const;

export type BlockchainVerificationStatus = (typeof blockchainVerificationStatuses)[number];

export class BlockchainVerificationMetadataDto {
  @ApiProperty({ enum: blockchainVerificationStatuses })
  blockchainStatus!: BlockchainVerificationStatus;

  @ApiProperty({ nullable: true, example: '80002' })
  chainId!: string | null;

  @ApiProperty({ nullable: true, example: '80002' })
  configuredChainId!: string | null;

  @ApiProperty({ nullable: true })
  contractAddress!: string | null;
}
