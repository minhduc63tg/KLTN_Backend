import { ApiProperty, ApiPropertyOptional } from '@nestjs/swagger';
import type { Prisma } from '../../../generated/prisma/client.js';

export interface AuditLogRecord {
  id: string;
  entityType: string;
  entityId: string;
  action: string;
  actorId: string | null;
  actorType: string;
  metadata: Prisma.JsonValue | null;
  createdAt: Date;
  actor: {
    id: string;
    fullName: string;
    email: string;
  } | null;
}

export class AuditLogActorDto {
  @ApiProperty({ format: 'uuid' })
  id!: string;

  @ApiProperty()
  fullName!: string;

  @ApiProperty({ format: 'email' })
  email!: string;
}

export class AuditLogResponseDto {
  @ApiProperty({ format: 'uuid' })
  id!: string;

  @ApiProperty()
  entityType!: string;

  @ApiProperty({ format: 'uuid' })
  entityId!: string;

  @ApiProperty()
  action!: string;

  @ApiPropertyOptional({ format: 'uuid', nullable: true })
  actorId!: string | null;

  @ApiProperty()
  actorType!: string;

  @ApiPropertyOptional({ type: AuditLogActorDto, nullable: true })
  actor!: AuditLogActorDto | null;

  @ApiPropertyOptional({ type: 'object', nullable: true, additionalProperties: true })
  metadata!: Prisma.JsonValue | null;

  @ApiProperty({ format: 'date-time' })
  createdAt!: Date;

  static fromRecord(record: AuditLogRecord): AuditLogResponseDto {
    return Object.assign(new AuditLogResponseDto(), record);
  }
}

export class PaginatedAuditLogsResponseDto {
  @ApiProperty({ type: [AuditLogResponseDto] })
  data!: AuditLogResponseDto[];

  @ApiProperty()
  page!: number;

  @ApiProperty()
  limit!: number;

  @ApiProperty()
  total!: number;

  @ApiProperty()
  totalPages!: number;
}
