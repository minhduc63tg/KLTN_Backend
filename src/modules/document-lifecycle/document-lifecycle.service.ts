import {
  ConflictException,
  Injectable,
  Logger,
  NotFoundException,
  type OnApplicationBootstrap,
  type OnApplicationShutdown,
} from '@nestjs/common';
import { PrismaService } from '../../database/prisma.service.js';
import { Prisma } from '../../generated/prisma/client.js';
import { closeSigning } from './close-signing.js';
import {
  businessToday,
  completedStatus,
  isPastExpiry,
  OPEN_SIGNING_STATUSES,
} from './lifecycle-policy.js';

export type DocumentKind = 'contract' | 'appendix';

@Injectable()
export class DocumentLifecycleService implements OnApplicationBootstrap, OnApplicationShutdown {
  private readonly logger = new Logger(DocumentLifecycleService.name);
  private timer?: NodeJS.Timeout;
  private initialTimer?: NodeJS.Timeout;
  private running = false;
  constructor(private readonly prisma: PrismaService) {}

  onApplicationBootstrap(): void {
    this.initialTimer = setTimeout(() => void this.refreshDue(), 1_000);
    this.initialTimer.unref();
    this.timer = setInterval(() => void this.refreshDue(), 30_000);
    this.timer.unref();
  }
  onApplicationShutdown(): void {
    if (this.timer) clearInterval(this.timer);
    if (this.initialTimer) clearTimeout(this.initialTimer);
  }

  async cancel(kind: DocumentKind, id: string, ownerId: string, reason: string): Promise<void> {
    await this.transact(async (tx) => {
      const doc =
        kind === 'contract'
          ? await tx.contract.findFirst({ where: { id, createdBy: ownerId }, select: { id: true } })
          : await tx.appendix.findFirst({
              where: { id, contract: { createdBy: ownerId } },
              select: { contractId: true },
            });
      if (!doc) this.notFound();
      await closeSigning(
        tx,
        {
          contractId: 'contractId' in doc ? doc.contractId : id,
          appendixId: kind === 'appendix' ? id : null,
        },
        'CANCELLED',
        reason,
        { id: ownerId, type: 'USER' },
      );
    });
  }

  async archive(kind: DocumentKind, id: string, ownerId: string, restore = false): Promise<void> {
    await this.transact(async (tx) => {
      const doc =
        kind === 'contract'
          ? await tx.contract.findFirst({
              where: { id, createdBy: ownerId },
              select: { status: true, archivedAt: true },
            })
          : await tx.appendix.findFirst({
              where: { id, contract: { createdBy: ownerId } },
              select: { status: true, archivedAt: true },
            });
      if (!doc) this.notFound();
      if ((OPEN_SIGNING_STATUSES as readonly string[]).includes(doc.status)) {
        throw new ConflictException({
          message: 'Complete or cancel the signing request before archiving.',
          code: 'DOCUMENT_SIGNING_IN_PROGRESS',
        });
      }
      if (doc.status === 'ARCHIVED')
        throw new ConflictException({
          message: 'Legacy archive has no recoverable original status.',
          code: 'LEGACY_ARCHIVE_NOT_RESTORABLE',
        });
      if (kind === 'contract' && !restore) {
        const openChildren = await tx.appendix.count({
          where: { contractId: id, status: 'PENDING_SIGNATURE' },
        });
        if (openChildren)
          throw new ConflictException({
            message: 'An appendix is still waiting for signatures.',
            code: 'APPENDIX_SIGNING_IN_PROGRESS',
          });
      }
      if (Boolean(doc.archivedAt) === !restore) return;
      const data = { archivedAt: restore ? null : new Date() };
      if (kind === 'contract') await tx.contract.update({ where: { id }, data });
      else await tx.appendix.update({ where: { id }, data });
      await tx.auditLog.create({
        data: {
          entityType: kind === 'contract' ? 'CONTRACT' : 'APPENDIX',
          entityId: id,
          action: restore ? 'DOCUMENT_UNARCHIVED' : 'DOCUMENT_ARCHIVED',
          actorId: ownerId,
          actorType: 'USER',
          metadata: { previousStatus: doc.status, statusPreserved: true },
        },
      });
    });
  }

  /** Bounded, idempotent catch-up also runs after server restarts; no PDF or RPC calls here. */
  async refreshDue(): Promise<void> {
    if (this.running) return;
    this.running = true;
    try {
      const today = new Date(`${businessToday()}T00:00:00.000Z`);
      const contracts = await this.prisma.contract.findMany({
        where: {
          OR: [
            {
              status: { in: ['SIGNED', 'ACTIVE', 'PENDING_SIGNATURE', 'PARTIALLY_SIGNED'] },
              expiryDate: { lt: today },
            },
            { status: 'SIGNED', OR: [{ effectiveDate: null }, { effectiveDate: { lte: today } }] },
          ],
        },
        select: { id: true },
        orderBy: { updatedAt: 'asc' },
        take: 100,
      });
      for (const doc of contracts) await this.refreshSafely('contract', doc.id);
      const appendices = await this.prisma.appendix.findMany({
        where: {
          OR: [
            {
              status: { in: ['SIGNED', 'ACTIVE', 'PENDING_SIGNATURE'] },
              contract: { OR: [{ status: 'EXPIRED' }, { expiryDate: { lt: today } }] },
            },
            {
              status: 'SIGNED',
              contract: { status: 'ACTIVE' },
              OR: [{ effectiveDate: null }, { effectiveDate: { lte: today } }],
            },
          ],
        },
        select: { id: true },
        orderBy: { updatedAt: 'asc' },
        take: 100,
      });
      for (const doc of appendices) await this.refreshSafely('appendix', doc.id);
    } catch (error) {
      this.logger.warn(
        `Lifecycle reconciliation deferred: ${error instanceof Error ? error.message : 'database unavailable'}`,
      );
    } finally {
      this.running = false;
    }
  }

  private async refreshSafely(kind: DocumentKind, id: string): Promise<void> {
    try {
      await this.refreshOne(kind, id);
    } catch {
      this.logger.warn(
        `Lifecycle transition deferred for ${kind} ${id}; other documents will continue.`,
      );
    }
  }

  private async refreshOne(kind: DocumentKind, id: string): Promise<void> {
    await this.transact(async (tx) => {
      const doc =
        kind === 'contract'
          ? await tx.contract.findUnique({
              where: { id },
              select: { status: true, effectiveDate: true, expiryDate: true },
            })
          : await tx.appendix.findUnique({
              where: { id },
              select: {
                contractId: true,
                status: true,
                effectiveDate: true,
                contract: { select: { status: true, effectiveDate: true, expiryDate: true } },
              },
            });
      if (!doc) return;
      const parent = 'contract' in doc ? doc.contract : null;
      const expiryDate = 'expiryDate' in doc ? doc.expiryDate : parent?.expiryDate;
      const expired = isPastExpiry(expiryDate) || parent?.status === 'EXPIRED';
      if ((OPEN_SIGNING_STATUSES as readonly string[]).includes(doc.status)) {
        if (expired)
          await closeSigning(
            tx,
            {
              contractId: 'contractId' in doc ? doc.contractId : id,
              appendixId: kind === 'appendix' ? id : null,
            },
            'EXPIRED',
            'Đã qua ngày hết hạn của hợp đồng; yêu cầu ký đã kết thúc.',
            { id: null, type: 'SYSTEM' },
          );
        return;
      }
      if (doc.status !== 'SIGNED' && doc.status !== 'ACTIVE') return;
      const effective =
        parent?.effectiveDate && (!doc.effectiveDate || parent.effectiveDate > doc.effectiveDate)
          ? parent.effectiveDate
          : doc.effectiveDate;
      const status = expired
        ? 'EXPIRED'
        : parent && parent.status !== 'ACTIVE'
          ? 'SIGNED'
          : completedStatus(effective, expiryDate);
      if (status === doc.status) return;
      const changed =
        kind === 'contract'
          ? await tx.contract.updateMany({ where: { id, status: doc.status }, data: { status } })
          : await tx.appendix.updateMany({ where: { id, status: doc.status }, data: { status } });
      if (!changed.count) return;
      await tx.auditLog.create({
        data: {
          entityType: kind === 'contract' ? 'CONTRACT' : 'APPENDIX',
          entityId: id,
          action: status === 'ACTIVE' ? 'DOCUMENT_ACTIVATED' : 'DOCUMENT_EXPIRED',
          actorType: 'SYSTEM',
          metadata: {
            previousStatus: doc.status,
            status,
            businessDate: businessToday(),
            timezone: 'Asia/Ho_Chi_Minh',
          },
        },
      });
    });
  }

  private async transact(work: (tx: Prisma.TransactionClient) => Promise<void>): Promise<void> {
    try {
      await this.prisma.$transaction(work, {
        isolationLevel: Prisma.TransactionIsolationLevel.Serializable,
        timeout: 15_000,
      });
    } catch (error) {
      if (error instanceof Prisma.PrismaClientKnownRequestError && error.code === 'P2034')
        throw new ConflictException({
          message: 'The document changed concurrently. Refresh and retry.',
          code: 'SIGNING_STATE_CHANGED',
        });
      throw error;
    }
  }
  private notFound(): never {
    throw new NotFoundException({ message: 'Document was not found.', code: 'DOCUMENT_NOT_FOUND' });
  }
}
