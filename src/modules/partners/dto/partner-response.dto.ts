import { ApiProperty, ApiPropertyOptional } from '@nestjs/swagger';

export interface PartnerRecord {
  id: string;
  ownerId: string;
  name: string;
  email: string | null;
  phone: string | null;
  address: string | null;
  createdAt: Date;
  updatedAt: Date;
}

export class PartnerResponseDto {
  @ApiProperty({ format: 'uuid' })
  id!: string;

  @ApiProperty({ format: 'uuid' })
  ownerId!: string;

  @ApiProperty()
  name!: string;

  @ApiPropertyOptional({ format: 'email', nullable: true })
  email!: string | null;

  @ApiPropertyOptional({ nullable: true })
  phone!: string | null;

  @ApiPropertyOptional({ nullable: true })
  address!: string | null;

  @ApiProperty({ format: 'date-time' })
  createdAt!: Date;

  @ApiProperty({ format: 'date-time' })
  updatedAt!: Date;

  static fromRecord(partner: PartnerRecord): PartnerResponseDto {
    return Object.assign(new PartnerResponseDto(), {
      id: partner.id,
      ownerId: partner.ownerId,
      name: partner.name,
      email: partner.email,
      phone: partner.phone,
      address: partner.address,
      createdAt: partner.createdAt,
      updatedAt: partner.updatedAt,
    });
  }
}

export class PaginatedPartnersResponseDto {
  @ApiProperty({ type: [PartnerResponseDto] })
  data!: PartnerResponseDto[];

  @ApiProperty()
  page!: number;

  @ApiProperty()
  limit!: number;

  @ApiProperty()
  total!: number;

  @ApiProperty()
  totalPages!: number;
}
