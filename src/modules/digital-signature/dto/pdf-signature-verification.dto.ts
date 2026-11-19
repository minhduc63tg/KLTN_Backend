import { ApiProperty } from '@nestjs/swagger';

export class PdfSignatureCheckDto {
  @ApiProperty({ nullable: true, example: 'Signature_4ad9ad1f-f663-49a6-b4f8-b3b73cbe3b38' })
  fieldName!: string | null;

  @ApiProperty({ nullable: true })
  signerName!: string | null;

  @ApiProperty({
    nullable: true,
    example: 'C=VN, O=KLTN Electronic Contract Demo, CN=Nguyễn Văn An',
  })
  certificateSubject!: string | null;

  @ApiProperty({ nullable: true })
  certificateSerial!: string | null;

  @ApiProperty({
    nullable: true,
    format: 'date-time',
    description: 'Signing time claimed in the signature dictionary (/M).',
  })
  claimedSigningTime!: string | null;

  @ApiProperty({
    nullable: true,
    format: 'date-time',
    description: 'RFC 3161 time-stamp time (PAdES-B-T).',
  })
  timestampTime!: string | null;

  @ApiProperty({ nullable: true, description: 'Null when the signature has no time-stamp.' })
  timestampValid!: boolean | null;

  @ApiProperty({ description: 'The signed bytes are unchanged and the signature value verifies.' })
  integrityValid!: boolean;

  @ApiProperty({
    description:
      'The signer certificate chains to the internal demo CA root (chữ ký số dùng chứng thư do CA nội bộ cấp).',
  })
  chainTrusted!: boolean;

  @ApiProperty({
    description: 'The signature covers the whole file (true only for the last signature).',
  })
  coversWholeDocument!: boolean;

  @ApiProperty({ nullable: true })
  error!: string | null;
}

export class PdfSignatureVerificationDto {
  @ApiProperty({
    description:
      'False when the verifying server has no internal demo CA root configured: signer certificates cannot be trusted, which says nothing about the file itself.',
  })
  trustAnchorAvailable!: boolean;

  @ApiProperty()
  parsable!: boolean;

  @ApiProperty()
  signatureCount!: number;

  @ApiProperty({ description: 'Every signature is intact and chains to the trusted root.' })
  allSignaturesValid!: boolean;

  @ApiProperty({
    description: 'Bytes were added after the last signature (incremental edit after signing).',
  })
  modifiedAfterLastSignature!: boolean;

  @ApiProperty({ type: [PdfSignatureCheckDto] })
  signatures!: PdfSignatureCheckDto[];

  @ApiProperty({ nullable: true })
  error!: string | null;
}
