export const GUEST_SIGNING_AUDIENCE = 'electronic-contract-guest-signing';
export const GUEST_SIGNING_ISSUER = 'electronic-contract-backend';

export interface GuestSigningPayload {
  sub: string;
  signerId: string;
  contractId: string;
  appendixId: string | null;
  tokenType: 'guest-signing';
  scope: 'document:sign';
  iat?: number;
  exp?: number;
}
