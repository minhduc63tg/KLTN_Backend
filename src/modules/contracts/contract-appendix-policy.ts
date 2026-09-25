import { ContractStatus } from '../../generated/prisma/enums.js';

export const APPENDIX_MANAGEABLE_CONTRACT_STATUSES: readonly ContractStatus[] = [
  ContractStatus.DRAFT,
  ContractStatus.SIGNED,
  ContractStatus.ACTIVE,
  ContractStatus.EXPIRED,
];

export function canManageAppendicesForContract(status: ContractStatus): boolean {
  return APPENDIX_MANAGEABLE_CONTRACT_STATUSES.includes(status);
}
