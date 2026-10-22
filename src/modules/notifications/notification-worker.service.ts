import {
  Injectable,
  Logger,
  type OnApplicationBootstrap,
  type OnApplicationShutdown,
} from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import { randomUUID } from 'node:crypto';
import { setTimeout as delay } from 'node:timers/promises';
import { PrismaService } from '../../database/prisma.service.js';
import { OtpService } from '../auth/otp.service.js';
import { businessToday } from '../document-lifecycle/lifecycle-policy.js';
import { REMINDER_INTERVAL_MS, safeNotificationPath } from './notification-policy.js';
import { NotificationsService } from './notifications.service.js';

@Injectable()
export class NotificationWorkerService implements OnApplicationBootstrap, OnApplicationShutdown {
  private readonly logger = new Logger(NotificationWorkerService.name);
  private timer?: NodeJS.Timeout;
  private initialTimer?: NodeJS.Timeout;
  private running = false;
  private stopping = false;
  constructor(
    private readonly prisma: PrismaService,
    private readonly notifications: NotificationsService,
    private readonly mail: OtpService,
    private readonly config: ConfigService,
  ) {}

  onApplicationBootstrap(): void {
    if (String(this.config.get('NOTIFICATIONS_ENABLED', 'true')) === 'false') return;
    this.initialTimer = setTimeout(() => void this.tick(), 3_000);
    this.initialTimer.unref();
    this.timer = setInterval(() => void this.tick(), 30_000);
    this.timer.unref();
  }
  onApplicationShutdown(): void {
    this.stopping = true;
    if (this.timer) clearInterval(this.timer);
    if (this.initialTimer) clearTimeout(this.initialTimer);
  }

  async tick(): Promise<void> {
    if (this.running || this.stopping) return;
    this.running = true;
    try {
      const events = await this.prisma.auditLog.findMany({
        where: {
          action: {
            in: [
              'SIGNER_SIGNED',
              'SIGNING_EXPIRED',
              'DOCUMENT_EXPIRED',
              'FINAL_SIGNED_ARTIFACT_CREATED',
            ],
          },
          notificationEvent: null,
        },
        select: { id: true },
        orderBy: [{ createdAt: 'asc' }, { id: 'asc' }],
        take: 100,
      });
      for (const event of events) {
        if (this.stopping) break;
        try {
          await this.notifications.queueEvent(event.id);
        } catch {
          this.logger.warn('A document notification event will be retried.');
        }
      }
      await this.queueAutomaticReminders();
      if (this.config.get('RESEND_API_KEY') && this.config.get('RESEND_DOMAIN'))
        await this.deliverDue();
      // Fixed-window recovery rate limits contain only HMAC identifiers and are bounded by retention.
      await this.prisma.requestThrottle.deleteMany({
        where: { expiresAt: { lt: new Date(Date.now() - 86_400_000) } },
      });
    } catch {
      this.logger.warn(
        'Notification worker deferred; check database connectivity and pending migrations.',
      );
    } finally {
      this.running = false;
    }
  }

  private async queueAutomaticReminders(): Promise<void> {
    const now = new Date();
    const cutoff = new Date(now.getTime() - REMINDER_INTERVAL_MS);
    const today = new Date(`${businessToday(now)}T00:00:00.000Z`);
    const rows = await this.prisma.contractSigner.findMany({
      where: {
        status: { in: ['PENDING', 'OTP_VERIFIED'] },
        AND: [
          {
            OR: [
              { userId: { not: null } },
              { invitationDeliveryStatus: 'SENT', invitationExpiresAt: { gt: now } },
            ],
          },
          { OR: [{ lastReminderAt: { lte: cutoff } }, { lastReminderAt: null }] },
          {
            contract: {
              archivedAt: null,
              OR: [{ expiryDate: null }, { expiryDate: { gte: today } }],
            },
          },
          {
            OR: [
              {
                appendixId: null,
                contract: {
                  status: { in: ['PENDING_SIGNATURE', 'PARTIALLY_SIGNED'] },
                  updatedAt: { lte: cutoff },
                },
              },
              {
                appendix: {
                  status: 'PENDING_SIGNATURE',
                  archivedAt: null,
                  updatedAt: { lte: cutoff },
                },
              },
            ],
          },
        ],
      },
      select: { id: true },
      orderBy: [{ lastReminderAt: { sort: 'asc', nulls: 'first' } }, { createdAt: 'asc' }],
      take: 100,
    });
    for (const row of rows) {
      if (this.stopping) break;
      // State and cooldown are checked again inside a serializable transaction.
      try {
        await this.notifications.remind(row.id, null, true);
      } catch {
        /* Another worker or a concurrent signature won; next scan uses fresh state. */
      }
    }
  }

  async deliverDue(): Promise<void> {
    const now = new Date();
    const leaseAvailable = { OR: [{ lockedUntil: null }, { lockedUntil: { lt: now } }] };
    const rows = await this.prisma.notification.findMany({
      where: { status: 'PENDING', scheduledAt: { lte: now }, ...leaseAvailable },
      orderBy: { createdAt: 'asc' },
      take: 20,
    });
    let nextSubmissionAt = 0;
    for (const row of rows) {
      if (this.stopping) break;
      const lockToken = randomUUID();
      const claimed = await this.prisma.notification.updateMany({
        where: { id: row.id, status: 'PENDING', ...leaseAvailable },
        data: {
          lockToken,
          lockedUntil: new Date(Date.now() + 120_000),
          attemptCount: { increment: 1 },
        },
      });
      if (!claimed.count) continue;
      const where = { id: row.id, lockToken };
      try {
        if (
          row.type === 'SIGNING_REMINDER' &&
          (!row.signerId || !(await this.notifications.canDeliverReminder(row.signerId)))
        ) {
          await this.prisma.notification.updateMany({
            where,
            data: { status: 'CANCELLED', lockToken: null, lockedUntil: null },
          });
          continue;
        }
        // Provider idempotency lasts 24h: do not automatically resend ambiguous old jobs beyond it.
        if (
          row.attemptCount >= 5 ||
          (row.attemptCount > 0 && Date.now() - row.createdAt.getTime() >= 23 * 3_600_000)
        ) {
          await this.prisma.notification.updateMany({
            where,
            data: { status: 'FAILED', lockToken: null, lockedUntil: null },
          });
          continue;
        }
        if (nextSubmissionAt > Date.now()) await delay(nextSubmissionAt - Date.now());
        nextSubmissionAt = Date.now() + 600;
        await this.mail.sendNotification(
          row.recipientEmail,
          row.title,
          row.body,
          safeNotificationPath(row.actionPath),
          `notification/${row.id}`,
        );
        await this.prisma.notification.updateMany({
          where,
          data: { status: 'SENT', sentAt: new Date(), lockToken: null, lockedUntil: null },
        });
      } catch {
        const attempts = row.attemptCount + 1;
        await this.prisma.notification.updateMany({
          where,
          data: {
            status: attempts >= 5 ? 'FAILED' : 'PENDING',
            scheduledAt: new Date(Date.now() + Math.min(3_600_000, 60_000 * 2 ** (attempts - 1))),
            lockToken: null,
            lockedUntil: null,
          },
        });
        this.logger.warn(
          'Notification email submission failed; delivery state was saved without provider details.',
        );
      }
    }
  }
}
