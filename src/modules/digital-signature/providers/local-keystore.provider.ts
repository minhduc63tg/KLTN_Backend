import {
  BadRequestException,
  ForbiddenException,
  Injectable,
  Logger,
  NotFoundException,
  ServiceUnavailableException,
} from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import { createHmac, hkdfSync, randomBytes, randomUUID, timingSafeEqual } from 'node:crypto';
import { PrismaService } from '../../../database/prisma.service.js';
import {
  buildPkcs12,
  certificateSerialHex,
  openPkcs12,
  rsaSignSha256Hash,
} from '../pki/ca-demo.js';
import { CaDemoService } from '../pki/ca-demo.service.js';
import {
  HASH_ALGORITHM_SHA256,
  SIGN_ALGORITHM_RSA_PKCS1,
  type SignatureActivationData,
  type SignHashOptions,
  type SigningAuthorizationContext,
  type SigningCredentialInfo,
  type SigningProvider,
  type SigningSubject,
} from '../signing-provider.interface.js';

const PROVIDER_NAME = 'LOCAL_KEYSTORE';
const SAD_TTL_MS = 2 * 60_000;
const MIN_REMAINING_VALIDITY_MS = 24 * 3600_000;
const USER_CERTIFICATE_VALID_DAYS = 365;
const GUEST_CERTIFICATE_VALID_DAYS = 30;

/**
 * Signing provider backed by the internal demo CA. Each registered user (or guest signer row)
 * gets a certificate issued on first use; its private key is stored server-side inside a
 * PKCS#12 keystore whose password is derived from SIGNING_KEYSTORE_SECRET.
 *
 * Limitation of this demo setup: the server holds the keys, so "authorize" relies on the
 * application's own authentication (account session or guest OTP) instead of a PIN that only
 * the signer knows. A remote CA closes that gap via CSC credentials/authorize.
 */
@Injectable()
export class LocalKeystoreProvider implements SigningProvider {
  readonly name = PROVIDER_NAME;
  private readonly logger = new Logger(LocalKeystoreProvider.name);

  constructor(
    private readonly prisma: PrismaService,
    private readonly caDemo: CaDemoService,
    private readonly config: ConfigService,
  ) {}

  async listCredentials(subject: SigningSubject): Promise<string[]> {
    const rows = await this.prisma.signingCredential.findMany({
      where: {
        provider: PROVIDER_NAME,
        revokedAt: null,
        notAfter: { gt: new Date(Date.now() + MIN_REMAINING_VALIDITY_MS) },
        ...(subject.kind === 'REGISTERED_USER'
          ? { userId: subject.userId }
          : { signerId: subject.signerId }),
      },
      orderBy: { createdAt: 'desc' },
      select: { id: true, certificatePem: true },
    });
    // Certificates from a previous (re-initialized) demo root can no longer be trusted.
    return rows
      .filter((row) => this.caDemo.isIssuedByCurrentRoot(row.certificatePem))
      .map((row) => row.id);
  }

  async ensureCredential(subject: SigningSubject): Promise<string> {
    const secret = this.requireSecret();
    const existing = await this.firstOpenableCredential(subject);
    if (existing) return existing;
    const lockKey =
      subject.kind === 'REGISTERED_USER'
        ? `signing-credential:user:${subject.userId}`
        : `signing-credential:signer:${subject.signerId}`;

    return this.prisma.$transaction(
      async (tx) => {
        await tx.$queryRaw`SELECT 1 FROM pg_advisory_xact_lock(hashtextextended(${lockKey}, 0))`;
        const raced = await this.firstOpenableCredential(subject);
        if (raced) return raced;

        if (subject.kind === 'GUEST_SIGNER') {
          // signer_id is unique: retire an expired/foreign-root credential before re-issuing.
          await tx.signingCredential.updateMany({
            where: { signerId: subject.signerId },
            data: { revokedAt: new Date(), signerId: null },
          });
        }
        const issued = this.caDemo.issueSigningCertificate(
          { commonName: subject.fullName, email: subject.email },
          subject.kind === 'REGISTERED_USER'
            ? USER_CERTIFICATE_VALID_DAYS
            : GUEST_CERTIFICATE_VALID_DAYS,
        );
        const id = randomUUID();
        const salt = randomBytes(16);
        const keystore = buildPkcs12(
          issued,
          [this.caDemo.getRootCertificatePem()],
          this.keystorePassword(secret, id, salt),
          subject.fullName,
        );
        const validity = this.caDemo.certificateValidity(issued.certificatePem);
        await tx.signingCredential.create({
          data: {
            id,
            provider: PROVIDER_NAME,
            userId: subject.kind === 'REGISTERED_USER' ? subject.userId : null,
            signerId: subject.kind === 'GUEST_SIGNER' ? subject.signerId : null,
            subjectName: subject.fullName,
            email: subject.email,
            serialNumber: certificateSerialHex(issued.certificatePem),
            certificatePem: issued.certificatePem,
            keystore: new Uint8Array(keystore),
            keystoreSalt: new Uint8Array(salt),
            notBefore: validity.notBefore,
            notAfter: validity.notAfter,
          },
        });
        return id;
      },
      { timeout: 30_000 },
    );
  }

  async getCredentialInfo(credentialId: string): Promise<SigningCredentialInfo> {
    const credential = await this.loadCredential(credentialId);
    const { certificateChain } = this.openKeystore(credential);
    return {
      credentialId,
      certificateChain,
      serialNumber: credential.serialNumber,
      subjectName: credential.subjectName,
      validFrom: credential.notBefore,
      validTo: credential.notAfter,
      keyAlgorithm: 'RSA',
      signAlgorithms: [SIGN_ALGORITHM_RSA_PKCS1],
    };
  }

  async authorize(
    credentialId: string,
    hashes: Buffer[],
    context: SigningAuthorizationContext,
  ): Promise<SignatureActivationData> {
    if (hashes.length === 0 || hashes.some((hash) => hash.length !== 32)) {
      throw new BadRequestException({
        message: 'Only SHA-256 hashes can be authorized.',
        code: 'SIGNING_HASH_INVALID',
      });
    }
    const credential = await this.loadCredential(credentialId);
    const allowed = credential.userId
      ? context.method === 'ACCOUNT_SESSION' && context.userId === credential.userId
      : context.method === 'GUEST_OTP' && context.signerId === credential.signerId;
    if (!allowed || context.authenticatedAt.getTime() > Date.now() + 5_000) {
      throw new ForbiddenException({
        message: 'The current identity cannot use this signing credential.',
        code: 'SIGNING_CREDENTIAL_NOT_AUTHORIZED',
      });
    }
    const expiresAt = new Date(Date.now() + SAD_TTL_MS);
    return {
      credentialId,
      hashes,
      expiresAt,
      token: this.sadMac(credentialId, hashes, expiresAt),
    };
  }

  async signHash(
    sad: SignatureActivationData,
    hashes: Buffer[],
    options: SignHashOptions,
  ): Promise<Buffer[]> {
    if (
      options.hashAlgorithmOid !== HASH_ALGORITHM_SHA256 ||
      options.signAlgorithmOid !== SIGN_ALGORITHM_RSA_PKCS1
    ) {
      throw new BadRequestException({
        message: 'Only SHA-256 with RSASSA-PKCS1-v1_5 is supported.',
        code: 'SIGNING_ALGORITHM_UNSUPPORTED',
      });
    }
    const expected = Buffer.from(this.sadMac(sad.credentialId, hashes, sad.expiresAt), 'utf8');
    const received = Buffer.from(sad.token, 'utf8');
    if (
      sad.expiresAt.getTime() < Date.now() ||
      expected.length !== received.length ||
      !timingSafeEqual(expected, received)
    ) {
      throw new ForbiddenException({
        message: 'The signing authorization is invalid, expired, or for different hashes.',
        code: 'SIGNING_AUTHORIZATION_INVALID',
      });
    }
    const credential = await this.loadCredential(sad.credentialId);
    const { privateKeyPem } = this.openKeystore(credential);
    return hashes.map((hash) => rsaSignSha256Hash(privateKeyPem, hash));
  }

  private async loadCredential(credentialId: string) {
    const credential = await this.prisma.signingCredential.findFirst({
      where: { id: credentialId, provider: PROVIDER_NAME, revokedAt: null },
    });
    if (!credential || !credential.keystore || !credential.keystoreSalt) {
      throw new NotFoundException({
        message: 'The signing credential was not found.',
        code: 'SIGNING_CREDENTIAL_NOT_FOUND',
      });
    }
    if (credential.notAfter.getTime() <= Date.now()) {
      throw new ForbiddenException({
        message: 'The signing certificate has expired.',
        code: 'SIGNING_CERTIFICATE_EXPIRED',
      });
    }
    return credential;
  }

  /**
   * First valid credential whose keystore opens with the current SIGNING_KEYSTORE_SECRET.
   * After the secret is rotated, older keystores cannot be opened: they are revoked so that a
   * fresh certificate is issued. Signatures already embedded in PDFs are unaffected.
   */
  private async firstOpenableCredential(subject: SigningSubject): Promise<string | null> {
    this.requireSecret(); // a missing secret must fail loudly, never revoke credentials
    for (const id of await this.listCredentials(subject)) {
      const row = await this.prisma.signingCredential.findUnique({
        where: { id },
        select: { id: true, keystore: true, keystoreSalt: true },
      });
      if (!row?.keystore || !row.keystoreSalt) continue;
      try {
        this.openKeystore(row);
        return id;
      } catch {
        this.logger.warn(
          `Signing credential ${id} cannot be opened with the current SIGNING_KEYSTORE_SECRET; revoking it so a new certificate is issued.`,
        );
        await this.prisma.signingCredential.update({
          where: { id },
          data: { revokedAt: new Date(), signerId: null },
        });
      }
    }
    return null;
  }

  private openKeystore(credential: {
    id: string;
    keystore: Uint8Array | null;
    keystoreSalt: Uint8Array | null;
  }) {
    return openPkcs12(
      Buffer.from(credential.keystore!),
      this.keystorePassword(
        this.requireSecret(),
        credential.id,
        Buffer.from(credential.keystoreSalt!),
      ),
    );
  }

  private keystorePassword(secret: string, credentialId: string, salt: Buffer): string {
    return Buffer.from(
      hkdfSync('sha256', secret, salt, `kltn:pkcs12:${credentialId}`, 32),
    ).toString('base64url');
  }

  private sadMac(credentialId: string, hashes: Buffer[], expiresAt: Date): string {
    const key = Buffer.from(hkdfSync('sha256', this.requireSecret(), 'kltn-sad', 'kltn:sad', 32));
    return createHmac('sha256', key)
      .update(
        [credentialId, expiresAt.toISOString(), ...hashes.map((hash) => hash.toString('hex'))].join(
          '.',
        ),
      )
      .digest('base64url');
  }

  private requireSecret(): string {
    const secret = this.config.get<string>('SIGNING_KEYSTORE_SECRET');
    if (!secret || secret.length < 32) {
      throw new ServiceUnavailableException({
        message: 'SIGNING_KEYSTORE_SECRET must be configured (at least 32 characters).',
        code: 'SIGNING_KEYSTORE_SECRET_MISSING',
      });
    }
    return secret;
  }
}
