import { Injectable, NotImplementedException } from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import type {
  SignatureActivationData,
  SignHashOptions,
  SigningAuthorizationContext,
  SigningCredentialInfo,
  SigningProvider,
  SigningSubject,
} from '../signing-provider.interface.js';

/**
 * Skeleton for a remote signing service that follows the Cloud Signature Consortium (CSC) API
 * model. Nothing here targets a specific Vietnamese CA: base URL, OAuth2 client and the exact
 * request/response details come from the contract and documentation of the chosen provider.
 *
 * Expected mapping (CSC API v2 method names, relative to the provider's service base URL):
 *   listCredentials   → credentials/list      (user identified by the provider's OAuth2 token)
 *   getCredentialInfo → credentials/info      (certificates=chain, certInfo=true)
 *   authorize         → credentials/authorize (numSignatures, hashes, PIN/OTP → SAD)
 *   signHash          → signatures/signHash   (credentialID, SAD, hashes, hashAlgo, signAlgo)
 *
 * Nothing else in the signing pipeline (PDF preparation, CMS, TSA, anchoring) must change.
 */
@Injectable()
export class RemoteCAProvider implements SigningProvider {
  readonly name = 'REMOTE_CA';

  constructor(private readonly config: ConfigService) {}

  /** e.g. REMOTE_CA_BASE_URL — supplied by the CA, never hard-coded here. */
  protected get baseUrl(): string | undefined {
    return this.config.get<string>('REMOTE_CA_BASE_URL');
  }

  async listCredentials(_subject: SigningSubject): Promise<string[]> {
    // TODO: obtain an OAuth2 access token for the signer (service or user scope per contract),
    // POST credentials/list and map credentialIDs; persist metadata in signing_credentials
    // (provider = REMOTE_CA, keystore = null).
    throw this.notImplemented('credentials/list');
  }

  async ensureCredential(_subject: SigningSubject): Promise<string> {
    // TODO: remote credentials are enrolled with the CA (identity proofing happens there).
    // Return the first usable credential from listCredentials, or fail with a clear error
    // asking the signer to register with the CA first.
    throw this.notImplemented('credentials/list');
  }

  async getCredentialInfo(_credentialId: string): Promise<SigningCredentialInfo> {
    // TODO: POST credentials/info with certificates="chain" and certInfo=true; decode the
    // base64 DER chain (signer first) and the key/sign algorithm list.
    throw this.notImplemented('credentials/info');
  }

  async authorize(
    _credentialId: string,
    _hashes: Buffer[],
    _context: SigningAuthorizationContext,
  ): Promise<SignatureActivationData> {
    // TODO: POST credentials/authorize with numSignatures = hashes.length, the base64 hashes
    // and the signer's PIN/OTP from context.credentialSecret (or the provider's push/OTP flow).
    // The returned SAD is bound to these hashes and expires quickly, so signing must happen
    // at the moment the signer acts — which is why the pipeline signs per signer.
    throw this.notImplemented('credentials/authorize');
  }

  async signHash(
    _sad: SignatureActivationData,
    _hashes: Buffer[],
    _options: SignHashOptions,
  ): Promise<Buffer[]> {
    // TODO: POST signatures/signHash with credentialID, SAD, hashes, hashAlgo
    // (options.hashAlgorithmOid) and signAlgo (options.signAlgorithmOid); decode signatures.
    throw this.notImplemented('signatures/signHash');
  }

  private notImplemented(operation: string): NotImplementedException {
    return new NotImplementedException({
      message: `Remote CA signing (${operation}) is not implemented yet.`,
      code: 'REMOTE_CA_NOT_IMPLEMENTED',
    });
  }
}
