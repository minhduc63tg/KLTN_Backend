import { ApiProperty } from '@nestjs/swagger';

export class PublicVerificationChecksDto {
  @ApiProperty({ nullable: true })
  uploadedFileMatchesDocument!: boolean | null;

  @ApiProperty()
  fileHashMatchesAnchor!: boolean;

  @ApiProperty()
  merkleProofValid!: boolean;

  @ApiProperty()
  transactionConfirmed!: boolean;

  @ApiProperty()
  onChainRootMatches!: boolean;
}

export class PublicVerificationResponseDto {
  @ApiProperty()
  verified!: boolean;

  @ApiProperty({ enum: ['CONTRACT_VERSION', 'APPENDIX'] })
  targetType!: 'CONTRACT_VERSION' | 'APPENDIX';

  @ApiProperty({ example: 'CTR-001' })
  contractCode!: string;

  @ApiProperty({ example: 'CTR-001' })
  documentCode!: string;

  @ApiProperty({ example: 'Service agreement' })
  title!: string;

  @ApiProperty({ nullable: true, example: 2 })
  versionNumber!: number | null;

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

  @ApiProperty({ type: PublicVerificationChecksDto })
  checks!: PublicVerificationChecksDto;
}
