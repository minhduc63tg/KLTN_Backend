import { ContractStatus } from '../../generated/prisma/enums.js';
import { canManageAppendicesForContract } from './contract-appendix-policy.js';

describe('contract appendix policy', () => {
  it.each([ContractStatus.DRAFT, ContractStatus.SIGNED, ContractStatus.ACTIVE])(
    'allows appendix drafts for %s contracts',
    (status) => {
      expect(canManageAppendicesForContract(status)).toBe(true);
    },
  );

  it.each([
    ContractStatus.PENDING_SIGNATURE,
    ContractStatus.PARTIALLY_SIGNED,
    ContractStatus.CANCELLED,
    ContractStatus.EXPIRED,
    ContractStatus.REJECTED,
    ContractStatus.ARCHIVED,
  ])('blocks appendix changes for %s contracts', (status) => {
    expect(canManageAppendicesForContract(status)).toBe(false);
  });
});
