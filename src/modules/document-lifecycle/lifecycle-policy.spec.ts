import {
  businessToday,
  completedStatus,
  isPastExpiry,
  assertSigningDates,
  assertNotArchived,
} from './lifecycle-policy.js';
const day = (value: string) => new Date(`${value}T00:00:00.000Z`);
describe('Document lifecycle dates', () => {
  it('uses Vietnam rather than UTC dates', () => {
    expect(businessToday(new Date('2026-10-19T17:00:00Z'))).toBe('2026-10-20');
  });
  it('keeps the expiry date inclusive until 23:59:59 Vietnam time', () => {
    expect(isPastExpiry(day('2026-10-19'), new Date('2026-10-19T16:59:59Z'))).toBe(false);
    expect(isPastExpiry(day('2026-10-19'), new Date('2026-10-19T17:00:00Z'))).toBe(true);
  });
  it('waits for a future effective date after all signatures', () => {
    expect(completedStatus(day('2026-10-21'), null, new Date('2026-10-19T10:00:00Z'))).toBe(
      'SIGNED',
    );
  });
  it('activates an undated fully signed document', () => {
    expect(completedStatus(null, null)).toBe('ACTIVE');
  });
  it('expires a fully signed document even when its effective date was not set', () => {
    expect(completedStatus(null, day('2020-01-01'))).toBe('EXPIRED');
  });
  it('blocks signing past expiry', () => {
    expect(() => assertSigningDates(day('2020-01-01'))).toThrow();
  });
  it('does not treat a missing expiry as expired', () => {
    expect(() => assertSigningDates(null)).not.toThrow();
  });
  it('blocks archived mutations but not reads', () => {
    expect(() => assertNotArchived(new Date())).toThrow();
    expect(() => assertNotArchived(null)).not.toThrow();
  });
});
