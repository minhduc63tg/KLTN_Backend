export type BlockchainEvidenceFailure =
  | 'NETWORK_MISMATCH'
  | 'DEPLOYMENT_MISMATCH'
  | 'TRANSACTION_REVERTED'
  | 'PENDING_CONFIRMATIONS'
  | 'EVIDENCE_MISMATCH';

export class BlockchainEvidenceError extends Error {
  constructor(
    readonly code: BlockchainEvidenceFailure,
    message: string,
  ) {
    super(message);
    this.name = 'BlockchainEvidenceError';
  }
}
