import { ApiProperty } from '@nestjs/swagger';

export class IssuePublicVerificationResponseDto {
  @ApiProperty({ enum: ['CONTRACT_VERSION', 'APPENDIX', 'FINAL_ARTIFACT'] })
  targetType!: 'CONTRACT_VERSION' | 'APPENDIX' | 'FINAL_ARTIFACT';

  @ApiProperty({
    description: 'Stable public identifier, also retrievable by the document owner',
    example: 'IuWaVQ7x0zbfz0Y3d6FAiYUdBxPvlNDpkf9SgQvZqRk',
  })
  verificationCode!: string;

  @ApiProperty({
    description: 'Relative public endpoint path to encode in a QR code',
    example: '/api/v1/public/verification/IuWaVQ7x0zbfz0Y3d6FAiYUdBxPvlNDpkf9SgQvZqRk',
  })
  verificationPath!: string;

  @ApiProperty({ format: 'date-time' })
  issuedAt!: string;

  @ApiProperty()
  revision!: number;
}
