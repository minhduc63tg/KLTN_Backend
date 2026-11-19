import { Injectable, Logger, type OnModuleInit, ServiceUnavailableException } from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import { X509Certificate } from 'node:crypto';
import { existsSync, readdirSync, readFileSync } from 'node:fs';
import { dirname, isAbsolute, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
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
  /** Roots replaced by `pki:init --force`; still trusted when verifying older signatures. */
  previousRoots: 'previous-roots',
} as const;

export const CA_DEMO_ORGANIZATION = 'KLTN Electronic Contract Demo';

const BACKEND_PACKAGE_NAME = 'electronic-contract-backend';

/** Backend project root (folder of its package.json), independent of the process cwd. */
export function backendRootDirectory(): string {
  let directory = dirname(fileURLToPath(import.meta.url));
  for (let depth = 0; depth < 10; depth += 1) {
    const packageFile = join(directory, 'package.json');
    if (existsSync(packageFile)) {
      try {
        const { name } = JSON.parse(readFileSync(packageFile, 'utf8')) as { name?: string };
        if (name === BACKEND_PACKAGE_NAME) return directory;
      } catch {
        // Not the backend package; keep walking up.
      }
    }
    const parent = dirname(directory);
    if (parent === directory) break;
    directory = parent;
  }
  return process.cwd();
}

/**
 * Resolves PKI_DIR. Relative paths are tried against the current directory first and then the
 * backend root, so starting the API from another folder (IDE debugger, monorepo root) still
 * finds the CA created by `npm run pki:init`.
 */
export function resolvePkiDirectory(configured: string | undefined): string {
  const value = configured?.trim() || 'pki';
  if (isAbsolute(value)) return value;
  const candidates = [resolve(process.cwd(), value), resolve(backendRootDirectory(), value)];
  return (
    candidates.find((candidate) => existsSync(join(candidate, CA_DEMO_FILES.rootCertificate))) ??
    candidates[candidates.length - 1]
  );
}

/**
 * Loads the internal demo CA created by `npm run pki:init` and issues signer certificates.
 * Material is read lazily so the API still boots when certificate-based signing is unused.
 */
@Injectable()
export class CaDemoService implements OnModuleInit {
  private readonly logger = new Logger(CaDemoService.name);
  private root?: PemKeyPair;
  private tsa?: PemKeyPair;
  private rootCertificatePem?: string;

  constructor(private readonly config: ConfigService) {}

  onModuleInit(): void {
    const directory = this.pkiDirectory;
    try {
      const fingerprint = new X509Certificate(this.getRootCertificatePem()).fingerprint256;
      this.logger.log(`Internal demo CA root loaded from ${directory} (SHA-256 ${fingerprint}).`);
    } catch {
      this.logger.warn(
        `Internal demo CA root not found in ${directory}. Certificate-based signing fails and uploaded signed PDFs cannot be trusted until you run npm run pki:init (or set PKI_DIR).`,
      );
    }
  }

  get pkiDirectory(): string {
    return resolvePkiDirectory(this.config.get<string>('PKI_DIR'));
  }

  /** Public root certificate; needs neither the passphrase nor the private key. */
  getRootCertificatePem(): string {
    if (!this.rootCertificatePem) {
      const path = resolve(this.pkiDirectory, CA_DEMO_FILES.rootCertificate);
      if (!existsSync(path)) throw this.notInitialized();
      this.rootCertificatePem = readFileSync(path, 'utf8');
    }
    return this.rootCertificatePem;
  }

  getRootCertificateDer(): Buffer {
    return pemToDer(this.getRootCertificatePem());
  }

  /**
   * Trust anchors for verifying signatures: the current root plus roots archived by
   * `pki:init --force`, so PDFs signed before a re-initialization still validate.
   */
  getTrustedRootCertificatesDer(): Buffer[] {
    const roots: Buffer[] = [];
    try {
      roots.push(this.getRootCertificateDer());
    } catch {
      // Reported by the caller as "no trust anchor available".
    }
    const archive = resolve(this.pkiDirectory, CA_DEMO_FILES.previousRoots);
    if (existsSync(archive)) {
      for (const file of readdirSync(archive).filter((name) => name.endsWith('.crt'))) {
        try {
          roots.push(pemToDer(readFileSync(join(archive, file), 'utf8')));
        } catch {
          this.logger.warn(`Ignoring unreadable archived root ${file}.`);
        }
      }
    }
    return roots;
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
      throw this.notInitialized();
    }
    return {
      certificatePem: readFileSync(certificatePath, 'utf8'),
      privateKeyPem: decryptPrivateKeyPem(readFileSync(keyPath, 'utf8'), passphrase),
    };
  }

  private notInitialized(): ServiceUnavailableException {
    return new ServiceUnavailableException({
      message:
        'The internal demo CA is not initialized. Set CA_DEMO_KEY_PASSPHRASE and run npm run pki:init.',
      code: 'CA_DEMO_NOT_INITIALIZED',
    });
  }
}
