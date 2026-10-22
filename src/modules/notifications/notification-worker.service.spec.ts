import { ConfigService } from '@nestjs/config';
import { jest } from '@jest/globals';
import { PrismaService } from '../../database/prisma.service.js';
import { OtpService } from '../auth/otp.service.js';
import { NotificationsService } from './notifications.service.js';
import { NotificationWorkerService } from './notification-worker.service.js';
const mock = () => jest.fn<(...args: any[]) => Promise<any>>();
function fixture() {
  const row = {
    id: 'job-id',
    type: 'SIGNING_REMINDER',
    signerId: 'signer-id',
    recipientEmail: 'signer@example.com',
    title: 'Reminder',
    body: 'Body',
    actionPath: '/app/signing',
    attemptCount: 0,
    createdAt: new Date(),
  };
  const prisma = {
    auditLog: { findMany: mock().mockResolvedValue([]) },
    contractSigner: { findMany: mock().mockResolvedValue([]) },
    requestThrottle: { deleteMany: mock().mockResolvedValue({ count: 0 }) },
    notification: {
      findMany: mock().mockResolvedValue([row]),
      updateMany: mock().mockResolvedValue({ count: 1 }),
    },
  };
  const mail = { sendNotification: mock().mockResolvedValue(undefined) };
  const notifications = {
    canDeliverReminder: mock().mockResolvedValue(true),
    queueEvent: mock().mockResolvedValue(undefined),
    remind: mock().mockResolvedValue(undefined),
  };
  const service = new NotificationWorkerService(
    prisma as unknown as PrismaService,
    notifications as unknown as NotificationsService,
    mail as unknown as OtpService,
    { get: (_key: string, fallback?: unknown) => fallback } as ConfigService,
  );
  return { row, prisma, mail, notifications, service };
}
describe('Notification email outbox', () => {
  it('retains the private pickup fragment in ready emails and uses the existing durable outbox', async () => {
    const f = fixture();
    f.row.type = 'GUEST_DOCUMENT_READY';
    f.row.actionPath = '/guest-documents#delivery=c5ba98bd-0ab4-4658-af11-83dad186251b';
    await f.service.deliverDue();
    expect(f.notifications.canDeliverReminder).not.toHaveBeenCalled();
    expect(f.mail.sendNotification).toHaveBeenCalledWith(
      f.row.recipientEmail,
      f.row.title,
      f.row.body,
      f.row.actionPath,
      'notification/job-id',
    );
  });
  it('still creates account notifications and automatic reminders without pretending unconfigured email was sent', async () => {
    const f = fixture();
    f.prisma.auditLog.findMany.mockResolvedValue([{ id: 'event-id' }]);
    f.prisma.contractSigner.findMany.mockResolvedValue([{ id: 'signer-id' }]);
    await f.service.tick();
    expect(f.notifications.queueEvent).toHaveBeenCalledWith('event-id');
    expect(f.notifications.remind).toHaveBeenCalledWith('signer-id', null, true);
    expect(f.mail.sendNotification).not.toHaveBeenCalled();
    expect(f.prisma.notification.findMany).not.toHaveBeenCalled();
    expect(f.prisma.contractSigner.findMany).toHaveBeenCalledWith(
      expect.objectContaining({
        take: 100,
        where: expect.objectContaining({ status: { in: ['PENDING', 'OTP_VERIFIED'] } }),
      }),
    );
  });
  it('continues with other events and candidates after a concurrent per-document conflict', async () => {
    const f = fixture();
    f.prisma.auditLog.findMany.mockResolvedValue([{ id: 'event-1' }, { id: 'event-2' }]);
    f.notifications.queueEvent.mockRejectedValueOnce(new Error('concurrent event claim'));
    f.prisma.contractSigner.findMany.mockResolvedValue([{ id: 'signer-1' }, { id: 'signer-2' }]);
    f.notifications.remind.mockRejectedValueOnce(new Error('concurrent signature'));
    await f.service.tick();
    expect(f.notifications.queueEvent).toHaveBeenCalledTimes(2);
    expect(f.notifications.remind).toHaveBeenCalledWith('signer-2', null, true);
    expect(f.prisma.requestThrottle.deleteMany).toHaveBeenCalled();
  });
  it('stops crash-reclaimed jobs at the same retry limit', async () => {
    const f = fixture();
    f.row.attemptCount = 5;
    await f.service.deliverDue();
    expect(f.mail.sendNotification).not.toHaveBeenCalled();
    expect(f.prisma.notification.updateMany).toHaveBeenLastCalledWith(
      expect.objectContaining({ data: expect.objectContaining({ status: 'FAILED' }) }),
    );
  });
  it('rechecks the signer and uses a stable provider idempotency key', async () => {
    const f = fixture();
    await f.service.deliverDue();
    expect(f.notifications.canDeliverReminder).toHaveBeenCalledWith('signer-id');
    expect(f.mail.sendNotification).toHaveBeenCalledWith(
      'signer@example.com',
      'Reminder',
      'Body',
      '/app/signing',
      'notification/job-id',
    );
    expect(f.prisma.notification.updateMany).toHaveBeenLastCalledWith(
      expect.objectContaining({
        data: expect.objectContaining({
          status: 'SENT',
          sentAt: expect.any(Date),
          lockToken: null,
        }),
      }),
    );
  });
  it('does not send if a different worker already acquired the lease', async () => {
    const f = fixture();
    f.prisma.notification.updateMany.mockResolvedValue({ count: 0 });
    await f.service.deliverDue();
    expect(f.mail.sendNotification).not.toHaveBeenCalled();
  });
  it('cancels stale queued reminders after signing/cancellation/expiry', async () => {
    const f = fixture();
    f.notifications.canDeliverReminder.mockResolvedValue(false);
    await f.service.deliverDue();
    expect(f.mail.sendNotification).not.toHaveBeenCalled();
    expect(f.prisma.notification.updateMany).toHaveBeenLastCalledWith(
      expect.objectContaining({ data: expect.objectContaining({ status: 'CANCELLED' }) }),
    );
  });
  it.each([0, 4])('persists retry/terminal failure after attempt count %s', async (count) => {
    const f = fixture();
    f.row.attemptCount = count;
    f.mail.sendNotification.mockRejectedValue(new Error('private-provider-detail'));
    await f.service.deliverDue();
    expect(f.prisma.notification.updateMany).toHaveBeenLastCalledWith(
      expect.objectContaining({
        data: expect.objectContaining({
          status: count === 4 ? 'FAILED' : 'PENDING',
          scheduledAt: expect.any(Date),
          lockToken: null,
        }),
      }),
    );
  });
  it('does not automatically resend ambiguous old attempts after provider deduplication expires', async () => {
    const f = fixture();
    f.row.attemptCount = 1;
    f.row.createdAt = new Date(Date.now() - 24 * 3_600_000);
    await f.service.deliverDue();
    expect(f.mail.sendNotification).not.toHaveBeenCalled();
    expect(f.prisma.notification.updateMany).toHaveBeenLastCalledWith(
      expect.objectContaining({ data: expect.objectContaining({ status: 'FAILED' }) }),
    );
  });
});
