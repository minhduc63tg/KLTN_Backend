import {
  ConflictException,
  HttpException,
  HttpStatus,
  Injectable,
  NotFoundException,
} from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import { createHash, randomUUID } from 'node:crypto';
import { PrismaService } from '../../database/prisma.service.js';
import { Prisma } from '../../generated/prisma/client.js';
import { GuestDocumentsService } from '../guest-documents/guest-documents.service.js';
import {
  REMINDER_INTERVAL_MS,
  reminderBlockedReason,
  type DocumentKind,
  type NotificationType,
} from './notification-policy.js';

const participantSelect = {
  id: true,
  fullName: true,
  email: true,
  userId: true,
  status: true,
  invitationExpiresAt: true,
  invitationDeliveryStatus: true,
  lastReminderAt: true,
} satisfies Prisma.ContractSignerSelect;
const ownerSelect = { id: true, email: true } satisfies Prisma.UserSelect;
const inboxSelect = {
  id: true,
  type: true,
  title: true,
  body: true,
  actionPath: true,
  status: true,
  readAt: true,
  createdAt: true,
  sentAt: true,
} satisfies Prisma.NotificationSelect;

@Injectable()
export class NotificationsService {
  constructor(
    private readonly prisma: PrismaService,
    private readonly config: ConfigService,
    private readonly guestDocuments: GuestDocumentsService,
  ) {}

  async listMine(userId: string, page: number, limit: number) {
    const where = { userId, status: { not: 'CANCELLED' as const } };
    const [items, total, unreadCount] = await Promise.all([
      this.prisma.notification.findMany({
        where,
        select: inboxSelect,
        orderBy: [{ createdAt: 'desc' }, { id: 'desc' }],
        skip: (page - 1) * limit,
        take: limit,
      }),
      this.prisma.notification.count({ where }),
      this.prisma.notification.count({ where: { ...where, readAt: null } }),
    ]);
    return { items, total, page, limit, totalPages: Math.ceil(total / limit), unreadCount };
  }

  async read(userId: string, id?: string): Promise<void> {
    const result = await this.prisma.notification.updateMany({
      where: { userId, ...(id ? { id } : {}), readAt: null },
      data: { readAt: new Date() },
    });
    if (id && !result.count && !(await this.prisma.notification.count({ where: { id, userId } })))
      throw this.notFound();
  }

  async reminderOverview(kind: DocumentKind, id: string, ownerId: string) {
    const target = await this.loadTarget(this.prisma, kind, id);
    if (!target || target.owner.id !== ownerId) throw this.notFound();
    const jobs = await this.prisma.notification.findMany({
      where: {
        contractId: target.contractId,
        appendixId: target.appendixId,
        type: 'SIGNING_REMINDER',
      },
      distinct: ['signerId'],
      orderBy: { createdAt: 'desc' },
      select: { signerId: true, status: true, createdAt: true, sentAt: true, attemptCount: true },
    });
    return {
      intervalHours: 24,
      emailEnabled: Boolean(
        this.config.get('RESEND_API_KEY') &&
          this.config.get('RESEND_DOMAIN') &&
          String(this.config.get('NOTIFICATIONS_ENABLED', 'true')) !== 'false',
      ),
      items: target.signers.map((signer) => ({
        signerId: signer.id,
        fullName: signer.fullName,
        email: signer.email,
        blockedReason: reminderBlockedReason(target, signer),
        nextAllowedAt: signer.lastReminderAt
          ? new Date(signer.lastReminderAt.getTime() + REMINDER_INTERVAL_MS)
          : null,
        latest: jobs.find((job) => job.signerId === signer.id) ?? null,
      })),
    };
  }

  async remind(
    signerId: string,
    ownerId: string | null,
    automatic = false,
  ): Promise<{ status: 'PENDING'; queuedAt: Date }> {
    return this.prisma
      .$transaction(
        async (tx) => {
          const scope = await tx.contractSigner.findUnique({
            where: { id: signerId },
            select: { contractId: true, appendixId: true },
          });
          if (!scope) throw this.notFound();
          const target = await this.loadTarget(
            tx,
            scope.appendixId ? 'appendix' : 'contract',
            scope.appendixId ?? scope.contractId,
          );
          if (!target || (!automatic && target.owner.id !== ownerId)) throw this.notFound();
          const signer = target.signers.find((item) => item.id === signerId);
          if (!signer) throw this.notFound();
          const now = new Date();
          const reason = reminderBlockedReason(target, signer, now);
          if (reason)
            throw new ConflictException({
              message: 'This signer cannot receive a reminder in the current document state.',
              code: reason,
            });
          const previous = signer.lastReminderAt ?? (automatic ? target.updatedAt : null);
          if (previous && previous.getTime() + REMINDER_INTERVAL_MS > now.getTime())
            throw new HttpException(
              {
                message: 'A reminder was recently queued. Please wait.',
                code: 'REMINDER_COOLDOWN',
                retryAfterSeconds: Math.ceil(
                  (previous.getTime() + REMINDER_INTERVAL_MS - now.getTime()) / 1000,
                ),
              },
              HttpStatus.TOO_MANY_REQUESTS,
            );
          const claimed = await tx.contractSigner.updateMany({
            where: { id: signerId, lastReminderAt: signer.lastReminderAt, status: signer.status },
            data: { lastReminderAt: now },
          });
          if (claimed.count !== 1)
            throw new ConflictException({
              message: 'Signer state changed. Refresh and retry.',
              code: 'SIGNING_STATE_CHANGED',
            });
          const label = `${target.kind === 'contract' ? 'hợp đồng' : 'phụ lục'} ${target.code}`;
          await tx.notification.create({
            data: {
              dedupeKey: `reminder:${signerId}:${randomUUID()}`,
              type: 'SIGNING_REMINDER',
              userId: signer.userId,
              recipientEmail: signer.email,
              contractId: target.contractId,
              appendixId: target.appendixId,
              signerId,
              title: `Nhắc ký ${label}`,
              body: `Bạn vẫn còn lượt ký cho ${label} — ${target.title}. Hãy xem tài liệu trước khi quyết định ký hoặc từ chối. ${signer.userId ? 'Mở mục Cần ký trên web để tiếp tục.' : 'Hãy mở lại email lời mời ký ban đầu. Nếu liên kết đã hết hạn, hãy liên hệ người tạo để cấp lại lời mời. Email nhắc này không thay thế mã mời hoặc OTP.'}`,
              actionPath: signer.userId ? '/app/signing' : null,
            },
          });
          await tx.auditLog.create({
            data: {
              entityType: target.kind === 'contract' ? 'CONTRACT' : 'APPENDIX',
              entityId: idOf(target),
              action: 'SIGNING_REMINDER_QUEUED',
              actorId: ownerId,
              actorType: automatic ? 'SYSTEM' : 'USER',
              metadata: { signerId, automatic },
            },
          });
          return { status: 'PENDING' as const, queuedAt: now };
        },
        { isolationLevel: Prisma.TransactionIsolationLevel.Serializable },
      )
      .catch((error: unknown) => {
        if (error instanceof Prisma.PrismaClientKnownRequestError && error.code === 'P2034')
          throw new ConflictException({
            message: 'Signing or reminder state changed. Refresh and retry.',
            code: 'SIGNING_STATE_CHANGED',
          });
        throw error;
      });
  }

  async queueEvent(eventId: string): Promise<void> {
    await this.prisma.$transaction(
      async (tx) => {
        const event = await tx.auditLog.findUnique({
          where: { id: eventId },
          include: { notificationEvent: true },
        });
        if (!event || event.notificationEvent) return;
        const metadata = (event.metadata ?? {}) as Record<string, unknown>;
        if (event.action === 'FINAL_SIGNED_ARTIFACT_CREATED') {
          if (typeof metadata.artifactId === 'string')
            await this.guestDocuments.queueForArtifact(tx, metadata.artifactId);
          await tx.notificationEvent.create({ data: { eventId } });
          return;
        }
        const kind: DocumentKind =
          event.action === 'SIGNER_SIGNED'
            ? metadata.appendixId
              ? 'appendix'
              : 'contract'
            : event.entityType === 'APPENDIX'
              ? 'appendix'
              : 'contract';
        const id =
          event.action === 'SIGNER_SIGNED'
            ? (metadata.appendixId ?? metadata.contractId)
            : event.entityId;
        const target = typeof id === 'string' ? await this.loadTarget(tx, kind, id) : null;
        const type: NotificationType =
          event.action === 'SIGNER_SIGNED' ? 'SIGNING_COMPLETED' : 'DOCUMENT_EXPIRED';
        const eligible =
          target &&
          (type === 'SIGNING_COMPLETED'
            ? target.signers.length > 0 &&
              target.signers.every((s) => s.status === 'SIGNED') &&
              ['SIGNED', 'ACTIVE', 'EXPIRED'].includes(target.status)
            : target.status === 'EXPIRED');
        if (target && eligible) {
          const recipients = new Map(
            target.signers.map((s) => [
              s.email.toLowerCase(),
              { email: s.email, userId: s.userId, actionPath: s.userId ? '/app/signing' : null },
            ]),
          );
          recipients.set(target.owner.email.toLowerCase(), {
            email: target.owner.email,
            userId: target.owner.id,
            actionPath:
              target.kind === 'contract'
                ? `/app/contracts/${target.contractId}`
                : `/app/contracts/${target.contractId}/appendices/${target.appendixId}`,
          });
          const label = `${target.kind === 'contract' ? 'Hợp đồng' : 'Phụ lục'} ${target.code}`;
          await tx.notification.createMany({
            skipDuplicates: true,
            data: [...recipients.values()].map((recipient) => ({
              dedupeKey: `${type}:${kind}:${id}:${createHash('sha256').update(recipient.email.toLowerCase()).digest('hex')}`,
              type,
              userId: recipient.userId,
              recipientEmail: recipient.email,
              contractId: target.contractId,
              appendixId: target.appendixId,
              title: `${label} ${type === 'SIGNING_COMPLETED' ? 'đã ký đủ' : 'đã hết hạn'}`,
              body:
                type === 'SIGNING_COMPLETED'
                  ? `${label} — ${target.title} đã được tất cả người ký hoàn tất. PDF kết quả được tạo riêng và có thể cần thời gian xử lý. Hoàn tất ký không đồng nghĩa đã ghi nhận blockchain. ${recipient.userId ? 'Mở hồ sơ/lịch sử ký để xem tài liệu.' : 'Bạn sẽ nhận email riêng kèm liên kết nhận bản cuối sau khi PDF được tạo thành công. Liên kết yêu cầu OTP gửi đến đúng email người ký, không yêu cầu ký lại.'}`
                  : `${label} — ${target.title} đã hết hạn theo ngày hết hạn của hợp đồng (giờ Việt Nam). Các lượt ký còn chờ đã kết thúc; chữ ký đã có và lịch sử vẫn được giữ. Thông báo hết hạn không phải kết luận file bị sửa đổi.`,
              actionPath: recipient.actionPath,
            })),
          });
        }
        await tx.notificationEvent.create({ data: { eventId } });
      },
      { isolationLevel: Prisma.TransactionIsolationLevel.Serializable },
    );
  }

  async canDeliverReminder(signerId: string): Promise<boolean> {
    const scope = await this.prisma.contractSigner.findUnique({
      where: { id: signerId },
      select: { contractId: true, appendixId: true },
    });
    if (!scope) return false;
    const target = await this.loadTarget(
      this.prisma,
      scope.appendixId ? 'appendix' : 'contract',
      scope.appendixId ?? scope.contractId,
    );
    const signer = target?.signers.find((item) => item.id === signerId);
    return Boolean(target && signer && !reminderBlockedReason(target, signer));
  }

  private async loadTarget(
    tx: Pick<Prisma.TransactionClient, 'contract' | 'appendix'>,
    kind: DocumentKind,
    id: string,
  ) {
    if (kind === 'contract') {
      const doc = await tx.contract.findUnique({
        where: { id },
        select: {
          id: true,
          code: true,
          title: true,
          status: true,
          updatedAt: true,
          archivedAt: true,
          expiryDate: true,
          creator: { select: ownerSelect },
          signers: { where: { appendixId: null }, select: participantSelect },
        },
      });
      return doc
        ? { ...doc, kind, contractId: doc.id, appendixId: null, owner: doc.creator }
        : null;
    }
    const doc = await tx.appendix.findUnique({
      where: { id },
      select: {
        id: true,
        contractId: true,
        code: true,
        title: true,
        status: true,
        updatedAt: true,
        archivedAt: true,
        signers: { select: participantSelect },
        contract: {
          select: { expiryDate: true, archivedAt: true, creator: { select: ownerSelect } },
        },
      },
    });
    return doc
      ? {
          ...doc,
          kind,
          appendixId: doc.id,
          owner: doc.contract.creator,
          expiryDate: doc.contract.expiryDate,
          archivedAt: doc.archivedAt ?? doc.contract.archivedAt,
        }
      : null;
  }

  private notFound(): NotFoundException {
    return new NotFoundException({
      message: 'Notification or document was not found.',
      code: 'NOTIFICATION_NOT_FOUND',
    });
  }
}

function idOf(target: { contractId: string; appendixId: string | null }): string {
  return target.appendixId ?? target.contractId;
}
