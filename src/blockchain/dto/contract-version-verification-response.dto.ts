import { ApiProperty } from '@nestjs/swagger';

export class ContractVersionVerificationChecksDto {
  @ApiProperty({ nullable: true })
  uploadedFileMatchesVersion!: boolean | null;

  @ApiProperty()
  fileHashMatchesAnchor!: boolean;

  @ApiProperty()
  merkleProofValid!: boolean;

  @ApiProperty()
  transactionConfirmed!: boolean;

  @ApiProperty()
  onChainRootMatches!: boolean;
}

export class ContractVersionVerificationResponseDto {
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
