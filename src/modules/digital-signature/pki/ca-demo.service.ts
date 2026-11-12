import { Injectable, ServiceUnavailableException } from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import { existsSync, readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import {
  certificateValidity,
  decryptPrivateKeyPem,
  isIssuedBy,
  issueCertificate,
  pemToDer,
  type CertificateSubject,
  type PemKeyPair,
} from './ca-demo.js';

export const CA_DEMO_FILES = {
  rootCertificate: 'root-ca.crt',
  rootKey: 'root-ca.key.enc.pem',
  tsaCertificate: 'tsa.crt',
  tsaKey: 'tsa.key.enc.pem',
} as const;

export const CA_DEMO_ORGANIZATION = 'KLTN Electronic Contract Demo';

/**
 * Loads the internal demo CA created by `npm run pki:init` and issues signer certificates.
 * Material is read lazily so the API still boots when certificate-based signing is unused.
 */
@Injectable()
export class CaDemoService {
  private root?: PemKeyPair;
  private tsa?: PemKeyPair;

  constructor(private readonly config: ConfigService) {}

  get pkiDirectory(): string {
    return resolve(this.config.get<string>('PKI_DIR') ?? 'pki');
  }

  getRootCertificatePem(): string {
    return this.loadRoot().certificatePem;
  }

  getRootCertificateDer(): Buffer {
    return pemToDer(this.getRootCertificatePem());
  }

  /** Signing-time certificate for the internal demo TSA (RFC 3161 fallback). */
  getTimeStampingAuthority(): PemKeyPair {
    if (!this.tsa) {
      this.tsa = this.readPair(CA_DEMO_FILES.tsaCertificate, CA_DEMO_FILES.tsaKey);
    }
    return this.tsa;
  }

  isIssuedByCurrentRoot(certificatePem: string): boolean {
    return isIssuedBy(this.getRootCertificatePem(), certificatePem);
  }

  certificateValidity(certificatePem: string): { notBefore: Date; notAfter: Date } {
    return certificateValidity(certificatePem);
  }

  issueSigningCertificate(subject: CertificateSubject, validDays: number): PemKeyPair {
    return issueCertificate(
      this.loadRoot(),
      { organization: CA_DEMO_ORGANIZATION, country: 'VN', ...subject },
      { profile: 'DOCUMENT_SIGNING', validDays },
    );
  }

  private loadRoot(): PemKeyPair {
    if (!this.root) {
      this.root = this.readPair(CA_DEMO_FILES.rootCertificate, CA_DEMO_FILES.rootKey);
    }
    return this.root;
  }

  private readPair(certificateFile: string, keyFile: string): PemKeyPair {
    const passphrase = this.config.get<string>('CA_DEMO_KEY_PASSPHRASE');
    const certificatePath = resolve(this.pkiDirectory, certificateFile);
    const keyPath = resolve(this.pkiDirectory, keyFile);
    if (!passphrase || !existsSync(certificatePath) || !existsSync(keyPath)) {
      throw new ServiceUnavailableException({
        message:
          'The internal demo CA is not initialized. Set CA_DEMO_KEY_PASSPHRASE and run npm run pki:init.',
        code: 'CA_DEMO_NOT_INITIALIZED',
      });
    }
    return {
      certificatePem: readFileSync(certificatePath, 'utf8'),
      privateKeyPem: decryptPrivateKeyPem(readFileSync(keyPath, 'utf8'), passphrase),
    };
  }
}
