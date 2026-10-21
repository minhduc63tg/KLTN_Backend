import { ConflictException } from '@nestjs/common';
import { Prisma } from '../../generated/prisma/client.js';

/** Caller authorizes the actor. Serializable transaction arbitrates concurrent signing. */
export async function closeSigning(
  tx: Prisma.TransactionClient,
  target: { contractId: string; appendixId: string | null },
  status: 'CANCELLED' | 'REJECTED' | 'EXPIRED',
  reason: string,
  actor: { id: string | null; type: string; signerId?: string },
): Promise<void> {
  const now = new Date();
  const changed = target.appendixId
    ? await tx.appendix.updateMany({
        where: { id: target.appendixId, status: 'PENDING_SIGNATURE', archivedAt: null },
        data: { status, closedAt: now, closureReason: reason },
      })
    : await tx.contract.updateMany({
        where: {
          id: target.contractId,
          status: { in: ['PENDING_SIGNATURE', 'PARTIALLY_SIGNED'] },
          archivedAt: null,
        },
        data: { status, closedAt: now, closureReason: reason },
      });
  if (changed.count !== 1)
    throw new ConflictException({
      message: 'The signing request is no longer open.',
      code: 'SIGNING_STATE_CHANGED',
    });
  await tx.contractSigner.updateMany({
    where: {
      ...target,
      status: { in: ['PENDING', 'OTP_VERIFIED', 'EXPIRED'] },
      ...(actor.signerId ? { id: { not: actor.signerId } } : {}),
    },
    data: {
      status: status === 'EXPIRED' ? 'EXPIRED' : 'CANCELLED',
      invitationTokenHash: null,
      invitationExpiresAt: null,
      otpHash: null,
      otpExpiresAt: null,
      otpVerifiedAt: null,
    },
  });
  await tx.auditLog.create({
    data: {
      entityType: target.appendixId ? 'APPENDIX' : 'CONTRACT',
      entityId: target.appendixId ?? target.contractId,
      action:
        status === 'REJECTED'
          ? 'SIGNING_DECLINED'
          : status === 'EXPIRED'
            ? 'SIGNING_EXPIRED'
            : 'SIGNING_CANCELLED',
      actorId: actor.id,
      actorType: actor.type,
      metadata: {
        ...target,
        reason,
        signerId: actor.signerId ?? null,
        closedAt: now.toISOString(),
      },
    },
  });
}
