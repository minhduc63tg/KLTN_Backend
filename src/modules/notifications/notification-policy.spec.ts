import { reminderBlockedReason, safeNotificationPath } from './notification-policy.js';
const now = new Date('2026-10-21T16:59:59Z');
const target = {
  status: 'PENDING_SIGNATURE',
  archivedAt: null,
  expiryDate: new Date('2026-10-21'),
};
const signer = {
  status: 'PENDING',
  userId: 'user-id',
  invitationExpiresAt: null,
  invitationDeliveryStatus: 'NOT_REQUIRED',
};

describe('Signing reminder policy', () => {
  it('allows only the exact non-credential guest receipt fragment', () => {
    const path = '/guest-documents#delivery=c5ba98bd-0ab4-4658-af11-83dad186251b';
    expect(safeNotificationPath(path)).toBe(path);
    expect(safeNotificationPath('/guest-documents#delivery=secret')).toBeNull();
    expect(safeNotificationPath(path + '&token=secret')).toBeNull();
    expect(
      safeNotificationPath('/guest-documents?delivery=c5ba98bd-0ab4-4658-af11-83dad186251b'),
    ).toBeNull();
  });
  it('accepts a registered signer through the inclusive Vietnam expiry date', () => {
    expect(reminderBlockedReason(target, signer, now)).toBeNull();
  });
  it('blocks immediately after midnight in Vietnam, not UTC', () => {
    expect(reminderBlockedReason(target, signer, new Date('2026-10-21T17:00:00Z'))).toBe(
      'SIGNING_NOT_OPEN',
    );
  });
  it.each(['SIGNED', 'ACTIVE', 'EXPIRED', 'CANCELLED', 'REJECTED', 'DRAFT', 'ARCHIVED'])(
    'never reminds a %s document',
    (status) => {
      expect(reminderBlockedReason({ ...target, status }, signer, now)).toBe('SIGNING_NOT_OPEN');
    },
  );
  it.each(['SIGNED', 'DECLINED', 'CANCELLED', 'EXPIRED'])('never reminds a %s signer', (status) => {
    expect(reminderBlockedReason(target, { ...signer, status }, now)).toBe('SIGNER_NOT_PENDING');
  });
  it('requires a successfully emailed, unexpired invitation for a guest without replacing it', () => {
    const guest = {
      ...signer,
      userId: null,
      invitationExpiresAt: new Date('2026-10-22'),
      invitationDeliveryStatus: 'SENT',
    };
    expect(reminderBlockedReason(target, guest, now)).toBeNull();
    expect(
      reminderBlockedReason(target, { ...guest, invitationDeliveryStatus: 'FAILED' }, now),
    ).toBe('INVITATION_RENEWAL_REQUIRED');
    expect(reminderBlockedReason(target, { ...guest, invitationExpiresAt: now }, now)).toBe(
      'INVITATION_RENEWAL_REQUIRED',
    );
  });
  it.each([
    'https://evil.test',
    '//evil.test',
    '/app/admin/users',
    '/app/signing?token=secret',
    '/app/signing#invitation=secret',
  ])('does not render unsafe or secret-bearing action path %s', (path) => {
    expect(safeNotificationPath(path)).toBeNull();
  });
});
