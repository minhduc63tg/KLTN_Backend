import { ApiProperty } from '@nestjs/swagger';
import { BlockchainVerificationMetadataDto } from './blockchain-verification-metadata.dto.js';

export class ContractVersionVerificationChecksDto {
  @ApiProperty({ nullable: true })
  uploadedFileMatchesVersion!: boolean | null;

  @ApiProperty()
  fileHashMatchesAnchor!: boolean;

  @ApiProperty()
  merkleProofValid!: boolean;

  @ApiProperty()
  transactionConfirmed!: boolean;

  @ApiProperty({ nullable: true })
  onChainRootMatches!: boolean | null;

  @ApiProperty({
    nullable: true,
    description:
      'The on-chain executor of the anchor is a published service wallet. Null when the anchor could not be read.',
  })
  executorTrusted!: boolean | null;
}

export class ContractVersionVerificationResponseDto extends BlockchainVerificationMetadataDto {
  @ApiProperty()
  verified!: boolean;

  @ApiProperty({ format: 'uuid' })
  contractId!: string;

  @ApiProperty({ format: 'uuid' })
  contractVersionId!: string;

  @ApiProperty({ format: 'uuid' })
  anchorBatchId!: string;

  @ApiProperty({ example: `0x${'a'.repeat(64)}` })
  fileHash!: string;

  @ApiProperty({ nullable: true, example: `0x${'d'.repeat(64)}` })
  uploadedFileHash!: string | null;

  @ApiProperty({ example: `0x${'b'.repeat(64)}` })
  merkleRoot!: string;

  @ApiProperty({ example: `0x${'c'.repeat(64)}` })
  txHash!: string;

  @ApiProperty({ nullable: true, example: '1' })
  chainBatchId!: string | null;

  @ApiProperty({ nullable: true, example: '1789142400' })
  chainTimestamp!: string | null;

  @ApiProperty({ nullable: true, example: '0x0000000000000000000000000000000000000001' })
  executor!: string | null;

  @ApiProperty({ type: ContractVersionVerificationChecksDto })
  checks!: ContractVersionVerificationChecksDto;
}
