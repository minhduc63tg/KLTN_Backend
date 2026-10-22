import { ConfigService } from '@nestjs/config';
import { jest } from '@jest/globals';
import { PrismaService } from '../../database/prisma.service.js';
import { NotificationsService } from './notifications.service.js';
import { GuestDocumentsService } from '../guest-documents/guest-documents.service.js';

const mock = () => jest.fn<(...args: any[]) => Promise<any>>();
function fixture() {
  const signer = {
    id: 'signer-id',
    fullName: 'Signer',
    email: 'signer@example.com',
    userId: 'signer-user',
    status: 'PENDING',
    invitationExpiresAt: null,
    invitationDeliveryStatus: 'NOT_REQUIRED',
    lastReminderAt: null,
  };
  const target = {
    id: 'contract-id',
    code: 'CTR-01',
    title: 'Test contract',
    status: 'PENDING_SIGNATURE',
    archivedAt: null,
    expiryDate: null,
    updatedAt: new Date(Date.now() - 90_000_000),
    creator: { id: 'owner-id', email: 'owner@example.com' },
    signers: [signer],
  };
  const tx = {
    contractSigner: {
      findUnique: mock().mockResolvedValue({ contractId: target.id, appendixId: null }),
      updateMany: mock().mockResolvedValue({ count: 1 }),
    },
    contract: { findUnique: mock().mockResolvedValue(target) },
    appendix: { findUnique: mock() },
    notification: {
      create: mock().mockResolvedValue({}),
      createMany: mock().mockResolvedValue({ count: 2 }),
      updateMany: mock().mockResolvedValue({ count: 1 }),
      findMany: mock().mockResolvedValue([]),
      count: mock().mockResolvedValue(0),
    },
    auditLog: {
      create: mock().mockResolvedValue({}),
      findUnique: mock().mockResolvedValue({
        id: 'event-id',
        action: 'SIGNER_SIGNED',
        metadata: { contractId: target.id, appendixId: null },
        notificationEvent: null,
      }),
    },
    notificationEvent: { create: mock().mockResolvedValue({}) },
  };
  const prisma = {
    ...tx,
    $transaction: jest.fn(async (work: (client: typeof tx) => Promise<any>) => work(tx)),
  };
  const delivery = { queueForArtifact: mock().mockResolvedValue({ queuedCount: 1 }) };
  return {
    tx,
    prisma,
    target,
    signer,
    delivery,
    service: new NotificationsService(
      prisma as unknown as PrismaService,
      { get: (_key: string, fallback?: unknown) => fallback } as unknown as ConfigService,
      delivery as unknown as GuestDocumentsService,
    ),
  };
}

describe('NotificationsService authorization and document scope', () => {
  it('queues guest receipt emails only from persisted final-artifact-ready events', async () => {
    const f = fixture();
    f.tx.auditLog.findUnique.mockResolvedValue({
      action: 'FINAL_SIGNED_ARTIFACT_CREATED',
      metadata: { artifactId: 'artifact-id' },
      notificationEvent: null,
    });
    await f.service.queueEvent('ready-event');
    expect(f.delivery.queueForArtifact).toHaveBeenCalledWith(f.tx, 'artifact-id');
    expect(f.tx.notification.createMany).not.toHaveBeenCalled();
    expect(f.tx.notificationEvent.create).toHaveBeenCalledWith({
      data: { eventId: 'ready-event' },
    });
  });
  it('leaves the ready event retryable if durable receipt notification creation fails', async () => {
    const f = fixture();
    f.tx.auditLog.findUnique.mockResolvedValue({
      action: 'FINAL_SIGNED_ARTIFACT_CREATED',
      metadata: { artifactId: 'artifact-id' },
      notificationEvent: null,
    });
    f.delivery.queueForArtifact.mockRejectedValueOnce(new Error('DB temporarily unavailable'));
    await expect(f.service.queueEvent('ready-event')).rejects.toThrow();
    expect(f.tx.notificationEvent.create).not.toHaveBeenCalled();
  });
  it('never creates a reminder for another owner', async () => {
    const f = fixture();
    await expect(f.service.remind('signer-id', 'other-owner')).rejects.toMatchObject({
      status: 404,
    });
    expect(f.tx.notification.create).not.toHaveBeenCalled();
  });
  it('uses only the appendix participants and the parent owner for appendix reminders', async () => {
    const f = fixture();
    f.tx.contractSigner.findUnique.mockResolvedValue({
      contractId: 'contract-id',
      appendixId: 'appendix-id',
    });
    f.tx.appendix.findUnique.mockResolvedValue({
      ...f.target,
      id: 'appendix-id',
      contractId: 'contract-id',
      contract: { expiryDate: null, archivedAt: null, creator: f.target.creator },
    });
    await f.service.remind('signer-id', 'owner-id');
    expect(f.tx.contract.findUnique).not.toHaveBeenCalled();
    expect(f.tx.notification.create).toHaveBeenCalledWith({
      data: expect.objectContaining({
        contractId: 'contract-id',
        appendixId: 'appendix-id',
        signerId: 'signer-id',
      }),
    });
  });
  it('queues, audits and updates the cooldown transactionally without mutating invitations/OTPs', async () => {
    const f = fixture();
    await expect(f.service.remind('signer-id', 'owner-id')).resolves.toMatchObject({
      status: 'PENDING',
    });
    expect(f.tx.notification.create).toHaveBeenCalledWith({
      data: expect.objectContaining({
        type: 'SIGNING_REMINDER',
        userId: 'signer-user',
        actionPath: '/app/signing',
        recipientEmail: 'signer@example.com',
      }),
    });
    expect(f.tx.contractSigner.updateMany).toHaveBeenCalledWith({
      where: { id: 'signer-id', lastReminderAt: null, status: 'PENDING' },
      data: { lastReminderAt: expect.any(Date) },
    });
  });
  it('shares the 24-hour cooldown between automatic and manual reminders', async () => {
    const f = fixture();
    f.signer.lastReminderAt = new Date() as never;
    await expect(f.service.remind('signer-id', 'owner-id')).rejects.toMatchObject({ status: 429 });
    await expect(f.service.remind('signer-id', null, true)).rejects.toMatchObject({ status: 429 });
    expect(f.tx.notification.create).not.toHaveBeenCalled();
  });
  it('does not immediately auto-remind when the signing workflow was just updated', async () => {
    const f = fixture();
    f.target.updatedAt = new Date();
    await expect(f.service.remind('signer-id', null, true)).rejects.toMatchObject({ status: 429 });
  });
  it('rejects a lost concurrent cooldown claim', async () => {
    const f = fixture();
    f.tx.contractSigner.updateMany.mockResolvedValue({ count: 0 });
    await expect(f.service.remind('signer-id', 'owner-id')).rejects.toMatchObject({ status: 409 });
    expect(f.tx.notification.create).not.toHaveBeenCalled();
  });
  it('does not notify completion until every signer in the exact target has signed', async () => {
    const f = fixture();
    await f.service.queueEvent('event-id');
    expect(f.tx.notification.createMany).not.toHaveBeenCalled();
    expect(f.tx.notificationEvent.create).toHaveBeenCalled();
  });
  it('deduplicates owner/signer recipients and explicitly distinguishes signing from blockchain', async () => {
    const f = fixture();
    f.target.status = 'SIGNED';
    f.signer.status = 'SIGNED';
    f.signer.email = f.target.creator.email;
    await f.service.queueEvent('event-id');
    const rows = f.tx.notification.createMany.mock.calls[0]![0].data;
    expect(rows).toHaveLength(1);
    expect(rows[0]).toMatchObject({
      userId: 'owner-id',
      actionPath: '/app/contracts/contract-id',
      type: 'SIGNING_COMPLETED',
    });
    expect(rows[0].body).toContain('không đồng nghĩa đã ghi nhận blockchain');
    expect(f.tx.notification.createMany).toHaveBeenCalledWith(
      expect.objectContaining({ skipDuplicates: true }),
    );
  });
  it('recognizes already consumed audit events after worker restart', async () => {
    const f = fixture();
    f.tx.auditLog.findUnique.mockResolvedValue({ notificationEvent: { eventId: 'event-id' } });
    await f.service.queueEvent('event-id');
    expect(f.tx.notificationEvent.create).not.toHaveBeenCalled();
    expect(f.tx.notification.createMany).not.toHaveBeenCalled();
  });
  it('notifies expiry even if only some participants have signed, without claiming a corrupt file', async () => {
    const f = fixture();
    f.target.status = 'EXPIRED';
    f.tx.auditLog.findUnique.mockResolvedValue({
      action: 'SIGNING_EXPIRED',
      entityType: 'CONTRACT',
      entityId: 'contract-id',
      notificationEvent: null,
    });
    await f.service.queueEvent('event-id');
    expect(f.tx.notification.createMany.mock.calls[0]![0].data[0]).toMatchObject({
      type: 'DOCUMENT_EXPIRED',
    });
    expect(f.tx.notification.createMany.mock.calls[0]![0].data[0].body).toContain(
      'không phải kết luận file bị sửa đổi',
    );
  });
  it('lists and marks only the authenticated account inbox', async () => {
    const f = fixture();
    await f.service.listMine('user-id', 2, 20);
    await f.service.read('user-id', 'notification-id');
    expect(f.tx.notification.findMany).toHaveBeenCalledWith(
      expect.objectContaining({
        where: { userId: 'user-id', status: { not: 'CANCELLED' } },
        skip: 20,
        take: 20,
      }),
    );
    expect(f.tx.notification.updateMany).toHaveBeenCalledWith({
      where: { userId: 'user-id', id: 'notification-id', readAt: null },
      data: { readAt: expect.any(Date) },
    });
  });
  it('shows an explicit email-disabled state without claiming delivery', async () => {
    const f = fixture();
    await expect(
      f.service.reminderOverview('contract', 'contract-id', 'owner-id'),
    ).resolves.toMatchObject({ emailEnabled: false, intervalHours: 24 });
  });
});
