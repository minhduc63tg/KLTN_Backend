import { Injectable, NotFoundException } from '@nestjs/common';
import { PrismaService } from '../../database/prisma.service.js';
import type { Prisma } from '../../generated/prisma/client.js';
import {
  AuditLogResponseDto,
  PaginatedAuditLogsResponseDto,
  type AuditLogRecord,
} from './dto/audit-log-response.dto.js';
import type { ListAuditLogsQueryDto } from './dto/list-audit-logs-query.dto.js';

const auditLogSelect = {
  id: true,
  entityType: true,
  entityId: true,
  action: true,
  actorId: true,
  actorType: true,
  metadata: true,
  createdAt: true,
  actor: {
    select: {
      id: true,
      fullName: true,
      email: true,
    },
  },
} as const;

@Injectable()
export class AuditLogsService {
  constructor(private readonly prisma: PrismaService) {}

  async listContractTimeline(
    contractId: string,
    ownerId: string,
    query: ListAuditLogsQueryDto,
  ): Promise<PaginatedAuditLogsResponseDto> {
    const contract = await this.prisma.contract.findFirst({
      where: { id: contractId, createdBy: ownerId },
      select: {
        id: true,
        versions: { select: { id: true } },
        appendices: { select: { id: true } },
        signers: { select: { id: true } },
      },
    });
    if (!contract) {
      throw new NotFoundException({
        message: 'Contract was not found.',
        code: 'CONTRACT_NOT_FOUND',
      });
    }

    const versionIds = contract.versions.map(({ id }) => id);
    const appendixIds = contract.appendices.map(({ id }) => id);
    const signerIds = contract.signers.map(({ id }) => id);
    const where: Prisma.AuditLogWhereInput = {
      OR: [
        { entityType: 'CONTRACT', entityId: contractId },
        ...(versionIds.length > 0
          ? [{ entityType: 'CONTRACT_VERSION', entityId: { in: versionIds } }]
          : []),
        ...(appendixIds.length > 0
          ? [{ entityType: 'APPENDIX', entityId: { in: appendixIds } }]
          : []),
        ...(signerIds.length > 0
          ? [
              {
                entityType: { in: ['CONTRACT_SIGNER', 'APPENDIX_SIGNER'] },
                entityId: { in: signerIds },
              },
            ]
          : []),
        { metadata: { path: ['contractId'], equals: contractId } },
      ],
    };

    const [logs, total] = await this.prisma.$transaction([
      this.prisma.auditLog.findMany({
        where,
        select: auditLogSelect,
        orderBy: [{ createdAt: 'desc' }, { id: 'desc' }],
        skip: (query.page - 1) * query.limit,
        take: query.limit,
      }),
      this.prisma.auditLog.count({ where }),
    ]);

    return {
      data: logs.map((log) => AuditLogResponseDto.fromRecord(log as AuditLogRecord)),
      page: query.page,
      limit: query.limit,
      total,
      totalPages: Math.ceil(total / query.limit),
    };
  }
}
