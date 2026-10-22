import { Injectable, NotFoundException } from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import { PrismaService } from '../database/prisma.service.js';
import { Prisma } from '../generated/prisma/client.js';
import { AnchorStatus } from '../generated/prisma/enums.js';
import { anchorBatchSelect } from './anchoring.service.js';
import { BlockchainService } from './blockchain.service.js';
import { AnchoringReconciliationService } from './anchoring-reconciliation.service.js';
import { AnchorBatchResponseDto } from './dto/anchor-batch-response.dto.js';
import {
  AnchorDeploymentScope,
  AnchorOperationsView,
  ListAnchorOperationsDto,
} from './dto/anchor-operations.dto.js';

const operationSelect = {
  ...anchorBatchSelect,
  signedTransaction: true,
  items: {
    select: {
      contractVersionId: true,
      appendixId: true,
      finalArtifactId: true,
      contractVersion: {
        select: { versionNumber: true, contract: { select: { code: true, title: true } } },
      },
      appendix: { select: { code: true, title: true } },
    },
  },
} as const;

@Injectable()
export class AnchorOperationsService {
  constructor(
    private readonly prisma: PrismaService,
    private readonly blockchain: BlockchainService,
    private readonly reconciliation: AnchoringReconciliationService,
    private readonly config: ConfigService,
  ) {}

  async list(query: ListAnchorOperationsDto) {
    let identityAvailable = this.blockchain.isConfigured();
    try {
      await this.blockchain.refreshRuntimeIdentity();
    } catch {
      identityAvailable = false;
    }
    const now = new Date();
    const cutoff = new Date(now.getTime() - this.timeout);
    const attention: Prisma.AnchorBatchWhereInput = {
      OR: [
        { status: AnchorStatus.FAILED },
        { failureCode: { not: null } },
        { errorMessage: { not: null } },
        {
          status: { in: [AnchorStatus.PENDING, AnchorStatus.SUBMITTED] },
          createdAt: { lte: cutoff },
        },
      ],
    };
    const identity = this.blockchain.getConfiguredIdentity();
    const search = query.search?.trim();
    const where: Prisma.AnchorBatchWhereInput = {
      AND: [
        ...(query.status ? [{ status: query.status }] : []),
        ...(query.view === AnchorOperationsView.ATTENTION ? [attention] : []),
        ...(query.deployment === AnchorDeploymentScope.CURRENT
          ? [
              {
                ...(identity.chainId !== null ? { chainId: identity.chainId } : {}),
                ...(identity.chainId === 31337n
                  ? identity.chainInstanceId
                    ? { chainInstanceId: identity.chainInstanceId }
                    : { id: { in: [] } }
                  : {}),
                ...(identity.contractAddress
                  ? {
                      contractAddress: {
                        equals: identity.contractAddress,
                        mode: 'insensitive' as const,
                      },
                    }
                  : {}),
              },
            ]
          : []),
        ...(search
          ? [
              {
                OR: [
                  { txHash: { contains: search, mode: 'insensitive' as const } },
                  { failureCode: { contains: search, mode: 'insensitive' as const } },
                  {
                    items: {
                      some: {
                        contractVersion: {
                          contract: { code: { contains: search, mode: 'insensitive' as const } },
                        },
                      },
                    },
                  },
                  {
                    items: {
                      some: {
                        appendix: { code: { contains: search, mode: 'insensitive' as const } },
                      },
                    },
                  },
                ],
              },
            ]
          : []),
      ],
    };
    const [records, total] = await Promise.all([
      this.prisma.anchorBatch.findMany({
        where,
        select: operationSelect,
        orderBy: [{ createdAt: 'desc' }, { id: 'desc' }],
        skip: (query.page - 1) * query.limit,
        take: query.limit,
      }),
      this.prisma.anchorBatch.count({ where }),
    ]);
    return {
      data: records.map((record) => this.map(record, now, identityAvailable)),
      total,
      page: query.page,
      limit: query.limit,
      totalPages: Math.ceil(total / query.limit),
      serverTime: now,
      workerEnabled: this.config.get<boolean>('BLOCKCHAIN_RECONCILIATION_ENABLED') ?? true,
      blockchainConfigured: this.blockchain.isConfigured(),
      maxRebroadcastAttempts: this.maxRebroadcasts,
      identityAvailable,
      currentChainInstanceId: identity.chainInstanceId ?? null,
    };
  }

  async act(id: string, actorId: string, rebroadcast = false) {
    // Persist the operator's intent before making RPC calls; outcomes remain in batch history.
    if (!(await this.prisma.anchorBatch.findUnique({ where: { id }, select: { id: true } })))
      throw new NotFoundException({
        code: 'ANCHOR_BATCH_NOT_FOUND',
        message: 'Anchor batch was not found.',
      });
    await this.prisma.auditLog.create({
      data: {
        entityType: 'ANCHOR_BATCH',
        entityId: id,
        action: rebroadcast ? 'ANCHOR_REBROADCAST_REQUESTED' : 'ANCHOR_CHECK_REQUESTED',
        actorId,
        actorType: 'USER',
        metadata: { sameHashOnly: true, automaticFeeBump: false },
      },
    });
    await this.reconciliation.checkNow(id, rebroadcast);
    const record = await this.prisma.anchorBatch.findUniqueOrThrow({
      where: { id },
      select: operationSelect,
    });
    return this.map(record, new Date());
  }

  private get timeout() {
    return this.config.get<number>('BLOCKCHAIN_PENDING_TIMEOUT_MS') ?? 300_000;
  }
  private get maxRebroadcasts() {
    return this.config.get<number>('BLOCKCHAIN_MAX_REBROADCAST_ATTEMPTS') ?? 3;
  }
  private map(
    record: Prisma.AnchorBatchGetPayload<{ select: typeof operationSelect }>,
    now: Date,
    identityAvailable = true,
  ) {
    const source = record.items.find((item) => item.contractVersionId || item.appendixId);
    const batch = AnchorBatchResponseDto.fromRecord(record, {
      contractVersionId: source?.contractVersionId ?? null,
      appendixId: source?.appendixId ?? null,
      finalArtifactId: record.items.find((item) => item.finalArtifactId)?.finalArtifactId ?? null,
    });
    batch.isCurrentDeployment = this.blockchain.isCurrentDeployment(record);
    return {
      batch,
      documentLabel: source?.contractVersion
        ? `${source.contractVersion.contract.code} · Phiên bản ${source.contractVersion.versionNumber} · ${source.contractVersion.contract.title}`
        : source?.appendix
          ? `${source.appendix.code} · ${source.appendix.title}`
          : null,
      needsAttention:
        record.status === AnchorStatus.FAILED ||
        !!record.failureCode ||
        !!record.errorMessage ||
        (([AnchorStatus.PENDING, AnchorStatus.SUBMITTED] as AnchorStatus[]).includes(
          record.status,
        ) &&
          now.getTime() - record.createdAt.getTime() >= this.timeout),
      canCheck:
        identityAvailable &&
        batch.isCurrentDeployment &&
        record.status !== AnchorStatus.FAILED &&
        (record.status !== AnchorStatus.PENDING ||
          now.getTime() - record.createdAt.getTime() >= this.timeout),
      canRebroadcast:
        identityAvailable &&
        batch.isCurrentDeployment &&
        record.status === AnchorStatus.SUBMITTED &&
        !!record.signedTransaction &&
        record.missingChecks >=
          (this.config.get<number>('BLOCKCHAIN_MISSING_CHECK_THRESHOLD') ?? 3) &&
        record.rebroadcastAttempts < this.maxRebroadcasts,
    };
  }
}
