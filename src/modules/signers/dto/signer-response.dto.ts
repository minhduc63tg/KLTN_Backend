import { ApiProperty, ApiPropertyOptional } from '@nestjs/swagger';
import { InvitationDeliveryStatus, SignerStatus } from '../../../generated/prisma/enums.js';

export interface SignerRecord {
  declinedAt?: Date | null;
  declineReason?: string | null;
  id: string;
  contractId: string;
  appendixId: string | null;
  userId: string | null;
  fullName: string;
  email: string;
  signerRole: string | null;
  status: SignerStatus;
  signatureImageUrl: string | null;
  invitationDeliveryStatus: InvitationDeliveryStatus;
  invitationDeliveryAttempts: number;
  invitationDeliveryError: string | null;
  invitationExpiresAt: Date | null;
  documentViewedAt: Date | null;
  viewedDocumentHash: string | null;
  signedAt: Date | null;
  createdAt: Date;
  updatedAt: Date;
}

export class SignerResponseDto {
  @ApiPropertyOptional({ format: 'date-time', nullable: true })
  declinedAt!: Date | null;
  @ApiPropertyOptional({ nullable: true })
  declineReason!: string | null;
  @ApiProperty({ format: 'uuid' })
  id!: string;

  @ApiProperty({ format: 'uuid' })
  contractId!: string;

  @ApiPropertyOptional({ format: 'uuid', nullable: true })
  appendixId!: string | null;

  @ApiPropertyOptional({ format: 'uuid', nullable: true })
  userId!: string | null;

  @ApiProperty()
  fullName!: string;

  @ApiProperty({ format: 'email' })
  email!: string;

  @ApiPropertyOptional({ nullable: true })
  signerRole!: string | null;

  @ApiProperty({ enum: SignerStatus })
  status!: SignerStatus;

  @ApiPropertyOptional({ format: 'uri', nullable: true })
  signatureImageUrl!: string | null;

  @ApiProperty({ enum: InvitationDeliveryStatus })
  invitationDeliveryStatus!: InvitationDeliveryStatus;

  @ApiProperty()
  invitationDeliveryAttempts!: number;

  @ApiPropertyOptional({ nullable: true })
  invitationDeliveryError!: string | null;

  @ApiPropertyOptional({ format: 'date-time', nullable: true })
  invitationExpiresAt!: Date | null;

  @ApiPropertyOptional({ format: 'date-time', nullable: true })
  documentViewedAt!: Date | null;

  @ApiPropertyOptional({ nullable: true })
  viewedDocumentHash!: string | null;

  @ApiPropertyOptional({ format: 'date-time', nullable: true })
  signedAt!: Date | null;

  @ApiProperty({ format: 'date-time' })
  createdAt!: Date;

  @ApiProperty({ format: 'date-time' })
  updatedAt!: Date;

  static fromRecord(signer: SignerRecord): SignerResponseDto {
    const status =
      !signer.userId &&
      (signer.status === SignerStatus.PENDING || signer.status === SignerStatus.OTP_VERIFIED) &&
      signer.invitationExpiresAt &&
      signer.invitationExpiresAt <= new Date()
        ? SignerStatus.EXPIRED
        : signer.status;
    return Object.assign(new SignerResponseDto(), {
      id: signer.id,
      declinedAt: signer.declinedAt ?? null,
      declineReason: signer.declineReason ?? null,
      contractId: signer.contractId,
      appendixId: signer.appendixId,
      userId: signer.userId,
      fullName: signer.fullName,
      email: signer.email,
      signerRole: signer.signerRole,
      status,
      signatureImageUrl: signer.signatureImageUrl,
      invitationDeliveryStatus: signer.invitationDeliveryStatus,
      invitationDeliveryAttempts: signer.invitationDeliveryAttempts,
      invitationDeliveryError: signer.invitationDeliveryError,
      invitationExpiresAt: signer.invitationExpiresAt,
      documentViewedAt: signer.documentViewedAt,
      viewedDocumentHash: signer.viewedDocumentHash,
      signedAt: signer.signedAt,
      createdAt: signer.createdAt,
      updatedAt: signer.updatedAt,
    });
  }
}

export class SigningDocumentResponseDto {
  @ApiProperty({ enum: ['CONTRACT', 'APPENDIX'] })
  type!: 'CONTRACT' | 'APPENDIX';

  @ApiProperty({ format: 'uuid' })
  id!: string;

  @ApiProperty({ format: 'uuid' })
  contractId!: string;

  @ApiProperty()
  contractCode!: string;

  @ApiProperty()
  contractTitle!: string;

  @ApiProperty()
  code!: string;

  @ApiProperty()
  title!: string;

  @ApiPropertyOptional({ format: 'uuid', nullable: true })
  versionId!: string | null;

  @ApiPropertyOptional({ minimum: 1, nullable: true })
  versionNumber!: number | null;

  @ApiProperty({
    description: 'Canonical lowercase 0x-prefixed SHA-256 hash of the frozen document bytes',
  })
  fileHash!: string;
}

export class SigningAssignmentResponseDto extends SignerResponseDto {
  @ApiProperty()
  canViewDocument!: boolean;
  @ApiPropertyOptional({ nullable: true })
  documentStatus!: string | null;
  @ApiPropertyOptional({ nullable: true })
  closureReason!: string | null;
  @ApiPropertyOptional({ type: SigningDocumentResponseDto, nullable: true })
  document!: SigningDocumentResponseDto | null;

  @ApiProperty({
    description: 'Authoritative indication that this assignment is currently open for signing',
  })
  canSign!: boolean;

  @ApiProperty({
    enum: ['CONFIGURED', 'OPEN', 'SIGNED', 'DECLINED', 'EXPIRED', 'CANCELLED', 'UNAVAILABLE'],
  })
  assignmentState!:
    | 'CONFIGURED'
    | 'OPEN'
    | 'SIGNED'
    | 'DECLINED'
    | 'EXPIRED'
    | 'CANCELLED'
    | 'UNAVAILABLE';

  @ApiPropertyOptional({ nullable: true })
  canSignReason!: string | null;

  static fromAssignment(
    signer: SignerRecord,
    document: SigningDocumentResponseDto | null,
    canSign: boolean,
    assignmentState: SigningAssignmentResponseDto['assignmentState'],
    canSignReason: string | null,
  ): SigningAssignmentResponseDto {
    return Object.assign(new SigningAssignmentResponseDto(), SignerResponseDto.fromRecord(signer), {
      document,
      canSign,
      assignmentState,
      canSignReason,
    });
  }
}

export class PaginatedSigningAssignmentsResponseDto {
  @ApiProperty({ type: [SigningAssignmentResponseDto] })
  data!: SigningAssignmentResponseDto[];

  @ApiProperty()
  page!: number;

  @ApiProperty()
  limit!: number;

  @ApiProperty()
  total!: number;

  @ApiProperty()
  totalPages!: number;
}

export class SigningAssignmentSummaryResponseDto {
  @ApiProperty()
  total!: number;

  @ApiProperty()
  pending!: number;

  @ApiProperty()
  signed!: number;
}

export class CreateSignerResponseDto {
  @ApiProperty({ type: SignerResponseDto })
  signer!: SignerResponseDto;

  @ApiPropertyOptional({
    description: 'One-time guest invitation token; absent for registered accounts',
  })
  invitationToken?: string;

  @ApiPropertyOptional({ format: 'date-time' })
  invitationExpiresAt?: Date;
}

export class InvitationResponseDto {
  @ApiProperty()
  invitationToken!: string;

  @ApiProperty({ format: 'date-time' })
  invitationExpiresAt!: Date;

  @ApiProperty({ enum: InvitationDeliveryStatus })
  invitationDeliveryStatus!: InvitationDeliveryStatus;
}
