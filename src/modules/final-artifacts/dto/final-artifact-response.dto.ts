import { ApiProperty, ApiPropertyOptional } from '@nestjs/swagger';
import { SigningAuthorizationMethod } from '../../../generated/prisma/enums.js';

export interface SigningEvidenceRecord {
  id: string;
  signerId: string;
  sourceDocumentHash: string;
  signatureImageHash: string;
  authorizationMethod: SigningAuthorizationMethod;
  consentedAt: Date;
  ipAddress: string | null;
  userAgent: string | null;
  createdAt: Date;
  /** Present for certificate-based (PADES) documents only. */
  certificateSerial?: string | null;
  padesLevel?: string | null;
  timestampAt?: Date | null;
  signer: {
    fullName: string;
    email: string;
    signerRole: string | null;
    signedAt: Date | null;
  };
}

export class SigningEvidenceResponseDto {
  @ApiProperty({ format: 'uuid' })
  id!: string;

  @ApiProperty({ format: 'uuid' })
  signerId!: string;

  @ApiProperty()
  fullName!: string;

  @ApiProperty({ format: 'email' })
  email!: string;

  @ApiPropertyOptional({ nullable: true })
  signerRole!: string | null;

  @ApiProperty({ enum: SigningAuthorizationMethod })
  authorizationMethod!: SigningAuthorizationMethod;

  @ApiProperty({ format: 'date-time' })
  consentedAt!: Date;

  @ApiProperty({ format: 'date-time' })
  signedAt!: Date;

  @ApiProperty()
  sourceDocumentHash!: string;

  @ApiProperty()
  signatureImageHash!: string;

  @ApiPropertyOptional({ nullable: true })
  ipAddress!: string | null;

  @ApiPropertyOptional({ nullable: true })
  userAgent!: string | null;

  @ApiPropertyOptional({
    nullable: true,
    description: 'Serial of the signer certificate issued by the internal demo CA (PADES only).',
  })
  certificateSerial!: string | null;

  @ApiPropertyOptional({ nullable: true, enum: ['B-B', 'B-T'] })
  padesLevel!: string | null;

  @ApiPropertyOptional({ nullable: true, format: 'date-time' })
  timestampAt!: Date | null;

  static fromRecord(record: SigningEvidenceRecord): SigningEvidenceResponseDto {
    if (!record.signer.signedAt) throw new Error('Signing evidence requires a signed signer.');
    return {
      id: record.id,
      signerId: record.signerId,
      fullName: record.signer.fullName,
      email: record.signer.email,
      signerRole: record.signer.signerRole,
      authorizationMethod: record.authorizationMethod,
      consentedAt: record.consentedAt,
      signedAt: record.signer.signedAt,
      sourceDocumentHash: record.sourceDocumentHash,
      signatureImageHash: record.signatureImageHash,
      ipAddress: record.ipAddress,
      userAgent: record.userAgent,
      certificateSerial: record.certificateSerial ?? null,
      padesLevel: record.padesLevel ?? null,
      timestampAt: record.timestampAt ?? null,
    };
  }
}

export interface FinalArtifactRecord {
  id: string;
  contractId: string | null;
  appendixId: string | null;
  sourceFileHash: string;
  evidenceHash: string;
  fileUrl: string;
  fileHash: string;
  formatVersion: string;
  generatedAt: Date;
  createdAt: Date;
}

export class FinalArtifactResponseDto {
  @ApiProperty({ format: 'uuid' })
  id!: string;

  @ApiProperty({ enum: ['CONTRACT', 'APPENDIX'] })
  targetType!: 'CONTRACT' | 'APPENDIX';

  @ApiPropertyOptional({ format: 'uuid', nullable: true })
  contractId!: string | null;

  @ApiPropertyOptional({ format: 'uuid', nullable: true })
  appendixId!: string | null;

  @ApiProperty()
  sourceFileHash!: string;

  @ApiProperty()
  evidenceHash!: string;

  @ApiProperty({ format: 'uri' })
  fileUrl!: string;

  @ApiProperty()
  fileHash!: string;

  @ApiProperty()
  formatVersion!: string;

  @ApiProperty({ format: 'date-time' })
  generatedAt!: Date;

  @ApiProperty({ type: [SigningEvidenceResponseDto] })
  evidence!: SigningEvidenceResponseDto[];

  static fromRecord(
    artifact: FinalArtifactRecord,
    evidence: SigningEvidenceRecord[],
  ): FinalArtifactResponseDto {
    return {
      id: artifact.id,
      targetType: artifact.contractId ? 'CONTRACT' : 'APPENDIX',
      contractId: artifact.contractId,
      appendixId: artifact.appendixId,
      sourceFileHash: artifact.sourceFileHash,
      evidenceHash: artifact.evidenceHash,
      fileUrl: artifact.fileUrl,
      fileHash: artifact.fileHash,
      formatVersion: artifact.formatVersion,
      generatedAt: artifact.generatedAt,
      evidence: evidence.map(SigningEvidenceResponseDto.fromRecord),
    };
  }
}
