import { ApiProperty } from '@nestjs/swagger';
import { BlockchainVerificationMetadataDto } from '../../../blockchain/dto/blockchain-verification-metadata.dto.js';
import { PdfSignatureVerificationDto } from '../../digital-signature/dto/pdf-signature-verification.dto.js';

export class PublicVerificationChecksDto {
  @ApiProperty({ nullable: true })
  uploadedFileMatchesDocument!: boolean | null;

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

  @ApiProperty({
    nullable: true,
    description:
      'Uploaded final PDF only: every PAdES signature and its RFC 3161 time-stamp are valid and nothing follows the last signature.',
  })
  pdfSignaturesValid!: boolean | null;
}

export class PublicVerificationResponseDto extends BlockchainVerificationMetadataDto {
  @ApiProperty()
  verified!: boolean;

  @ApiProperty({ enum: ['CONTRACT_VERSION', 'APPENDIX', 'FINAL_ARTIFACT'] })
  targetType!: 'CONTRACT_VERSION' | 'APPENDIX' | 'FINAL_ARTIFACT';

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

  @ApiProperty({ type: PdfSignatureVerificationDto, nullable: true })
  pdfSignatures!: PdfSignatureVerificationDto | null;
}
