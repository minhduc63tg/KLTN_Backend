import { isPastExpiry } from '../document-lifecycle/lifecycle-policy.js';

export const REMINDER_INTERVAL_MS = 24 * 60 * 60_000;
export type NotificationType =
  | 'SIGNING_REMINDER'
  | 'SIGNING_COMPLETED'
  | 'DOCUMENT_EXPIRED'
  | 'GUEST_DOCUMENT_READY';
export type DocumentKind = 'contract' | 'appendix';

export interface ReminderTarget {
  status: string;
  archivedAt: Date | null;
  expiryDate: Date | null;
}
export interface ReminderSigner {
  status: string;
  userId: string | null;
  invitationExpiresAt: Date | null;
  invitationDeliveryStatus: string;
}

export function reminderBlockedReason(
  target: ReminderTarget,
  signer: ReminderSigner,
  now = new Date(),
): string | null {
  if (
    target.archivedAt ||
    !['PENDING_SIGNATURE', 'PARTIALLY_SIGNED'].includes(target.status) ||
    isPastExpiry(target.expiryDate, now)
  )
    return 'SIGNING_NOT_OPEN';
  if (!['PENDING', 'OTP_VERIFIED'].includes(signer.status)) return 'SIGNER_NOT_PENDING';
  if (
    !signer.userId &&
    (!signer.invitationExpiresAt ||
      signer.invitationExpiresAt <= now ||
      signer.invitationDeliveryStatus !== 'SENT')
  )
    return 'INVITATION_RENEWAL_REQUIRED';
  return null;
}

export function safeNotificationPath(path: string | null): string | null {
  if (
    path &&
    /^\/guest-documents#delivery=[a-f0-9]{8}-[a-f0-9]{4}-[a-f0-9]{4}-[a-f0-9]{4}-[a-f0-9]{12}$/.test(
      path,
    )
  )
    return path;
  return path && /^\/app\/(contracts\/[a-f0-9-]+(?:\/appendices\/[a-f0-9-]+)?|signing)$/.test(path)
    ? path
    : null;
}
