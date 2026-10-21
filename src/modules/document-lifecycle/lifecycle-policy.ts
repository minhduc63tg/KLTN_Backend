import { ConflictException } from '@nestjs/common';

export const OPEN_SIGNING_STATUSES = ['PENDING_SIGNATURE', 'PARTIALLY_SIGNED'] as const;
export const COMPLETED_STATUSES = ['SIGNED', 'ACTIVE', 'EXPIRED'] as const;

/** Business dates are inclusive, in Vietnam; never compare them to UTC midnight. */
export function businessToday(now = new Date()): string {
  return new Intl.DateTimeFormat('en-CA', {
    timeZone: 'Asia/Ho_Chi_Minh',
    year: 'numeric',
    month: '2-digit',
    day: '2-digit',
  }).format(now);
}
export function dateKey(value: Date | null | undefined): string | null {
  return value ? value.toISOString().slice(0, 10) : null;
}
export function isPastExpiry(expiryDate?: Date | null, now = new Date()): boolean {
  const expiry = dateKey(expiryDate);
  return Boolean(expiry && expiry < businessToday(now));
}
export function completedStatus(
  effectiveDate?: Date | null,
  expiryDate?: Date | null,
  now = new Date(),
): 'SIGNED' | 'ACTIVE' | 'EXPIRED' {
  if (isPastExpiry(expiryDate, now)) return 'EXPIRED';
  const effective = dateKey(effectiveDate);
  return effective && effective > businessToday(now) ? 'SIGNED' : 'ACTIVE';
}
export function assertSigningDates(expiryDate?: Date | null): void {
  if (isPastExpiry(expiryDate))
    throw new ConflictException({
      message: 'The document has passed its expiry date. Signing is closed.',
      code: 'DOCUMENT_EXPIRED',
    });
}
export function assertNotArchived(archivedAt?: Date | null): void {
  if (archivedAt)
    throw new ConflictException({
      message: 'Restore this document before changing it.',
      code: 'DOCUMENT_ARCHIVED',
    });
}
