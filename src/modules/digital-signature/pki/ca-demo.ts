import {
  constants,
  createPrivateKey,
  generateKeyPairSync,
  privateEncrypt,
  randomBytes,
} from 'node:crypto';
import forge from 'node-forge';

/**
 * Internal demo certificate authority ("CA nội bộ"). Certificates issued here are only trusted
 * by relying parties that explicitly import the demo root certificate; they are not issued by a
 * licensed public CA.
 *
 * Certificates deliberately carry no CRL/OCSP URLs: there is no revocation service to reach,
 * and an unreachable URL would make validators report the signature as unknown.
 */

export interface PemKeyPair {
  certificatePem: string;
  privateKeyPem: string;
}

export interface CertificateSubject {
  commonName: string;
  email?: string;
  organization?: string;
  organizationalUnit?: string;
  country?: string;
}

export type CertificateProfile = 'DOCUMENT_SIGNING' | 'TIME_STAMPING';

const SHA256_DIGEST_INFO_PREFIX = Buffer.from('3031300d060960864801650304020105000420', 'hex');

function generateRsaKey(bits: number): forge.pki.rsa.PrivateKey {
  const { privateKey } = generateKeyPairSync('rsa', {
    modulusLength: bits,
    publicKeyEncoding: { type: 'spki', format: 'pem' },
    privateKeyEncoding: { type: 'pkcs1', format: 'pem' },
  });
  return forge.pki.privateKeyFromPem(privateKey) as forge.pki.rsa.PrivateKey;
}

function randomSerialHex(): string {
  const bytes = randomBytes(16);
  bytes[0] &= 0x7f; // keep the INTEGER positive
  bytes[0] |= 0x01; // and avoid a leading zero octet
  return bytes.toString('hex');
}

/**
 * node-forge UTF-8-encodes UTF8String values itself when serializing, so values are passed as
 * plain JS strings here; parsed names (raw UTF-8 bytes) are decoded back in `issuerAttributes`.
 */
function subjectAttributes(subject: CertificateSubject): forge.pki.CertificateField[] {
  const utf8 = (value: string) => value.normalize('NFC');
  const attributes: forge.pki.CertificateField[] = [];
  if (subject.country) attributes.push({ name: 'countryName', value: subject.country });
  if (subject.organization) {
    attributes.push({
      name: 'organizationName',
      value: utf8(subject.organization),
      valueTagClass: forge.asn1.Type.UTF8 as unknown as forge.asn1.Class,
    });
  }
  if (subject.organizationalUnit) {
    attributes.push({
      shortName: 'OU',
      value: utf8(subject.organizationalUnit),
      valueTagClass: forge.asn1.Type.UTF8 as unknown as forge.asn1.Class,
    });
  }
  attributes.push({
    name: 'commonName',
    value: utf8(subject.commonName),
    valueTagClass: forge.asn1.Type.UTF8 as unknown as forge.asn1.Class,
  });
  if (subject.email) attributes.push({ name: 'emailAddress', value: subject.email });
  return attributes;
}

/** Re-usable copy of a parsed certificate's subject that re-encodes byte-identically. */
function issuerAttributes(certificate: forge.pki.Certificate): forge.pki.CertificateField[] {
  return certificate.subject.attributes.map((attribute) => ({
    ...attribute,
    value:
      (attribute.valueTagClass as unknown) === forge.asn1.Type.UTF8
        ? forge.util.decodeUtf8(attribute.value as string)
        : attribute.value,
  }));
}

export function createRootCa(subject: CertificateSubject, validYears = 10): PemKeyPair {
  const key = generateRsaKey(3072);
  const certificate = forge.pki.createCertificate();
  certificate.publicKey = forge.pki.setRsaPublicKey(key.n, key.e);
  certificate.serialNumber = randomSerialHex();
  certificate.validity.notBefore = new Date(Date.now() - 60_000);
  certificate.validity.notAfter = new Date(Date.now() + validYears * 365 * 24 * 3600_000);
  const attributes = subjectAttributes(subject);
  certificate.setSubject(attributes);
  certificate.setIssuer(attributes);
  certificate.setExtensions([
    { name: 'basicConstraints', cA: true, critical: true },
    { name: 'keyUsage', keyCertSign: true, cRLSign: true, critical: true },
    { name: 'subjectKeyIdentifier' },
  ]);
  certificate.sign(key, forge.md.sha256.create());
  return {
    certificatePem: forge.pki.certificateToPem(certificate),
    privateKeyPem: forge.pki.privateKeyToPem(key),
  };
}

export function issueCertificate(
  ca: PemKeyPair,
  subject: CertificateSubject,
  options: { profile: CertificateProfile; validDays: number; keyBits?: number },
): PemKeyPair {
  const caCertificate = forge.pki.certificateFromPem(ca.certificatePem);
  const caKey = forge.pki.privateKeyFromPem(ca.privateKeyPem);
  const key = generateRsaKey(options.keyBits ?? 2048);
  const certificate = forge.pki.createCertificate();
  certificate.publicKey = forge.pki.setRsaPublicKey(key.n, key.e);
  certificate.serialNumber = randomSerialHex();
  certificate.validity.notBefore = new Date(Date.now() - 60_000);
  certificate.validity.notAfter = new Date(Date.now() + options.validDays * 24 * 3600_000);
  certificate.setSubject(subjectAttributes(subject));
  certificate.setIssuer(issuerAttributes(caCertificate));
  const extensions: unknown[] = [
    { name: 'basicConstraints', cA: false, critical: true },
    { name: 'keyUsage', digitalSignature: true, nonRepudiation: true, critical: true },
    { name: 'subjectKeyIdentifier' },
    {
      name: 'authorityKeyIdentifier',
      keyIdentifier: caCertificate.generateSubjectKeyIdentifier().getBytes(),
    },
  ];
  if (options.profile === 'TIME_STAMPING') {
    extensions.push({ name: 'extKeyUsage', timeStamping: true, critical: true });
  }
  if (subject.email) {
    extensions.push({ name: 'subjectAltName', altNames: [{ type: 1, value: subject.email }] });
  }
  certificate.setExtensions(extensions as forge.pki.CertificateField[]);
  certificate.sign(caKey, forge.md.sha256.create());
  return {
    certificatePem: forge.pki.certificateToPem(certificate),
    privateKeyPem: forge.pki.privateKeyToPem(key),
  };
}

export function pemToDer(pem: string): Buffer {
  const certificate = forge.pki.certificateFromPem(pem);
  return Buffer.from(
    forge.asn1.toDer(forge.pki.certificateToAsn1(certificate)).getBytes(),
    'binary',
  );
}

export function certificateSerialHex(pem: string): string {
  return forge.pki.certificateFromPem(pem).serialNumber.toLowerCase();
}

export function certificateValidity(pem: string): { notBefore: Date; notAfter: Date } {
  const { notBefore, notAfter } = forge.pki.certificateFromPem(pem).validity;
  return { notBefore, notAfter };
}

/** True when `issuerPem` signed `certificatePem` (signature and name chaining). */
export function isIssuedBy(issuerPem: string, certificatePem: string): boolean {
  try {
    return forge.pki
      .certificateFromPem(issuerPem)
      .verify(forge.pki.certificateFromPem(certificatePem));
  } catch {
    return false;
  }
}

export function buildPkcs12(
  keyPair: PemKeyPair,
  chainPems: string[],
  password: string,
  friendlyName: string,
): Buffer {
  const key = forge.pki.privateKeyFromPem(keyPair.privateKeyPem);
  const certificates = [keyPair.certificatePem, ...chainPems].map((pem) =>
    forge.pki.certificateFromPem(pem),
  );
  const asn1 = forge.pkcs12.toPkcs12Asn1(key, certificates, password, {
    algorithm: 'aes256',
    friendlyName,
    generateLocalKeyId: true,
  });
  return Buffer.from(forge.asn1.toDer(asn1).getBytes(), 'binary');
}

export interface OpenedPkcs12 {
  privateKeyPem: string;
  /** DER certificates, signer first. */
  certificateChain: Buffer[];
}

export function openPkcs12(p12: Buffer, password: string): OpenedPkcs12 {
  const asn1 = forge.asn1.fromDer(forge.util.createBuffer(p12.toString('binary')));
  const pkcs12 = forge.pkcs12.pkcs12FromAsn1(asn1, true, password);
  const keyBag = pkcs12.getBags({ bagType: forge.pki.oids.pkcs8ShroudedKeyBag })[
    forge.pki.oids.pkcs8ShroudedKeyBag
  ]?.[0];
  if (!keyBag?.key) throw new Error('The keystore has no private key.');
  const key = keyBag.key as forge.pki.rsa.PrivateKey;
  const certificates = (
    pkcs12.getBags({ bagType: forge.pki.oids.certBag })[forge.pki.oids.certBag] ?? []
  )
    .map((bag) => bag.cert)
    .filter((cert): cert is forge.pki.Certificate => Boolean(cert));
  const isLeaf = (cert: forge.pki.Certificate) =>
    (cert.publicKey as forge.pki.rsa.PublicKey).n.equals(key.n);
  const ordered = [...certificates.filter(isLeaf), ...certificates.filter((c) => !isLeaf(c))];
  if (!ordered.length || !isLeaf(ordered[0])) {
    throw new Error('The keystore has no certificate for its private key.');
  }
  return {
    privateKeyPem: forge.pki.privateKeyToPem(key),
    certificateChain: ordered.map((cert) =>
      Buffer.from(forge.asn1.toDer(forge.pki.certificateToAsn1(cert)).getBytes(), 'binary'),
    ),
  };
}

/** Encrypts a private key as PKCS#8 (AES-256-CBC, PBKDF2) for storage on disk. */
export function encryptPrivateKeyPem(privateKeyPem: string, passphrase: string): string {
  return createPrivateKey(privateKeyPem)
    .export({ type: 'pkcs8', format: 'pem', cipher: 'aes-256-cbc', passphrase })
    .toString();
}

/** Decrypts an encrypted PKCS#8 key back to the PKCS#1 PEM that node-forge expects. */
export function decryptPrivateKeyPem(encryptedPem: string, passphrase: string): string {
  return createPrivateKey({ key: encryptedPem, format: 'pem', passphrase })
    .export({ type: 'pkcs1', format: 'pem' })
    .toString();
}

/** RSASSA-PKCS1-v1_5 over an already computed SHA-256 hash (what CSC signHash also does). */
export function rsaSignSha256Hash(privateKeyPem: string, hash: Buffer): Buffer {
  if (hash.length !== 32) throw new Error('A SHA-256 hash is required.');
  return privateEncrypt(
    { key: privateKeyPem, padding: constants.RSA_PKCS1_PADDING },
    Buffer.concat([SHA256_DIGEST_INFO_PREFIX, hash]),
  );
}
