import { ApiProperty } from '@nestjs/swagger';
import { PdfSignatureVerificationDto } from '../../modules/digital-signature/dto/pdf-signature-verification.dto.js';
import { BlockchainVerificationMetadataDto } from './blockchain-verification-metadata.dto.js';

export class FinalArtifactVerificationChecksDto {
  @ApiProperty({ nullable: true })
  uploadedFileMatchesArtifact!: boolean | null;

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
      'Uploaded file only: every PAdES signature is valid and nothing follows the last one. Null when no file was uploaded or it has no certificate-based signature.',
  })
  pdfSignaturesValid!: boolean | null;
}

export class FinalArtifactVerificationResponseDto extends BlockchainVerificationMetadataDto {
  @ApiProperty()
  verified!: boolean;

  @ApiProperty({ format: 'uuid' })
  finalArtifactId!: string;

  @ApiProperty({ enum: ['CONTRACT', 'APPENDIX'] })
  targetType!: 'CONTRACT' | 'APPENDIX';

  @ApiProperty({ format: 'uuid' })
  documentId!: string;

  @ApiProperty({ format: 'uuid' })
  anchorBatchId!: string;

  @ApiProperty()
  fileHash!: string;

  @ApiProperty({ nullable: true })
  uploadedFileHash!: string | null;

  @ApiProperty()
  merkleRoot!: string;

  @ApiProperty()
  txHash!: string;

  @ApiProperty({ nullable: true })
  chainBatchId!: string | null;

  @ApiProperty({ nullable: true })
  chainTimestamp!: string | null;

  @ApiProperty({ nullable: true })
  executor!: string | null;

  @ApiProperty({ type: FinalArtifactVerificationChecksDto })
  checks!: FinalArtifactVerificationChecksDto;

  @ApiProperty({ type: PdfSignatureVerificationDto, nullable: true })
  pdfSignatures!: PdfSignatureVerificationDto | null;
}
