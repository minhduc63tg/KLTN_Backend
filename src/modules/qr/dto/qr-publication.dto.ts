import { ApiProperty } from '@nestjs/swagger';
import { IsInt, Min } from 'class-validator';

export enum QrTarget {
  CONTRACT_VERSION = 'contract-version',
  APPENDIX = 'appendix',
  FINAL_ARTIFACT = 'final-artifact',
}

export class ChangeQrPublicationDto {
  @ApiProperty({ minimum: 1, description: 'Revision currently displayed to the owner' })
  @IsInt()
  @Min(1)
  expectedRevision!: number;
}

export class QrPublicationResponseDto {
  @ApiProperty({ enum: ['CONTRACT_VERSION', 'APPENDIX', 'FINAL_ARTIFACT'] })
  targetType!: 'CONTRACT_VERSION' | 'APPENDIX' | 'FINAL_ARTIFACT';

  @ApiProperty({ enum: ['NOT_ISSUED', 'ACTIVE', 'REVOKED'] })
  status!: 'NOT_ISSUED' | 'ACTIVE' | 'REVOKED';

  @ApiProperty({ nullable: true })
  revision!: number | null;

  @ApiProperty({ nullable: true, format: 'date-time' })
  issuedAt!: string | null;

  @ApiProperty({ nullable: true, format: 'date-time' })
  revokedAt!: string | null;

  @ApiProperty({
    nullable: true,
    description: 'Public identifier; never authorizes private document access',
  })
  verificationCode!: string | null;

  @ApiProperty({ nullable: true })
  verificationPath!: string | null;

  @ApiProperty({
    description: 'A pre-upgrade hash-only link is also active until explicit rotation/revocation',
  })
  legacyLinkActive!: boolean;
}
