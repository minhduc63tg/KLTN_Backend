/**
 * Signing-provider contract, shaped after the Cloud Signature Consortium (CSC) remote-signing
 * model: list credentials → read certificate chain → authorize specific hashes (SAD) → signHash.
 *
 * Everything that builds PDFs, CMS structures, timestamps or blockchain anchors depends only on
 * this interface. Swapping the internal demo CA (LocalKeystoreProvider) for a real remote CA
 * means binding a different class to SIGNING_PROVIDER in digital-signature.module.ts.
 */

export const SIGNING_PROVIDER = Symbol('SIGNING_PROVIDER');

export const HASH_ALGORITHM_SHA256 = '2.16.840.1.101.3.4.2.1';
export const SIGN_ALGORITHM_RSA_PKCS1 = '1.2.840.113549.1.1.1';

export type SigningSubject =
  | { kind: 'REGISTERED_USER'; userId: string; fullName: string; email: string }
  | { kind: 'GUEST_SIGNER'; signerId: string; fullName: string; email: string };

export interface SigningCredentialInfo {
  credentialId: string;
  /** DER certificates, signer certificate first, then issuing CA certificate(s). */
  certificateChain: Buffer[];
  serialNumber: string;
  subjectName: string;
  validFrom: Date;
  validTo: Date;
  keyAlgorithm: 'RSA';
  signAlgorithms: string[];
}

/** How the application already authenticated the signer for this signing action. */
export interface SigningAuthorizationContext {
  method: 'ACCOUNT_SESSION' | 'GUEST_OTP';
  signerId: string;
  /** Registered user performing the action (ACCOUNT_SESSION only). */
  userId?: string;
  authenticatedAt: Date;
  /**
   * Secret the signer types for the CA itself (PIN/OTP for CSC credentials/authorize).
   * The internal demo CA does not use it; a remote CA will.
   */
  credentialSecret?: string;
}

/** Signature Activation Data: proof that the signer authorized exactly these hashes. */
export interface SignatureActivationData {
  credentialId: string;
  token: string;
  hashes: Buffer[];
  expiresAt: Date;
}

export interface SignHashOptions {
  hashAlgorithmOid: string;
  signAlgorithmOid: string;
}

export interface SigningProvider {
  /** Stable identifier persisted with credentials and evidence, e.g. LOCAL_KEYSTORE. */
  readonly name: string;
  /** CSC credentials/list. Returns usable credential ids for the subject (may be empty). */
  listCredentials(subject: SigningSubject): Promise<string[]>;
  /**
   * Returns a usable credential id, enrolling one when the provider supports it (the demo CA
   * issues certificates on demand; a remote CA requires enrollment outside this system).
   */
  ensureCredential(subject: SigningSubject): Promise<string>;
  /** CSC credentials/info. */
  getCredentialInfo(credentialId: string): Promise<SigningCredentialInfo>;
  /** CSC credentials/authorize: binds the signer's authorization to specific hashes. */
  authorize(
    credentialId: string,
    hashes: Buffer[],
    context: SigningAuthorizationContext,
  ): Promise<SignatureActivationData>;
  /** CSC signatures/signHash: raw signature values, one per authorized hash, in order. */
  signHash(
    sad: SignatureActivationData,
    hashes: Buffer[],
    options: SignHashOptions,
  ): Promise<Buffer[]>;
}
