import { createPublicKey, verify } from 'node:crypto';
import { createHash } from 'node:crypto';
import forge from 'node-forge';
import {
  buildPkcs12,
  createRootCa,
  decryptPrivateKeyPem,
  encryptPrivateKeyPem,
  isIssuedBy,
  issueCertificate,
  openPkcs12,
  pemToDer,
  rsaSignSha256Hash,
} from './ca-demo.js';

describe('internal demo CA', () => {
  const root = createRootCa({ commonName: 'Root (CA nội bộ)', organization: 'Org', country: 'VN' });
  const leaf = issueCertificate(
    root,
    { commonName: 'Nguyễn Văn An', email: 'an@example.test', country: 'VN' },
    { profile: 'DOCUMENT_SIGNING', validDays: 30 },
  );

  it('issues certificates that chain to the root with Vietnamese names intact', () => {
    expect(isIssuedBy(root.certificatePem, leaf.certificatePem)).toBe(true);
    const other = createRootCa({ commonName: 'Other root' });
    expect(isIssuedBy(other.certificatePem, leaf.certificatePem)).toBe(false);

    const parsed = forge.pki.certificateFromPem(leaf.certificatePem);
    const cn = parsed.subject.getField('CN') as { value: string };
    expect(forge.util.decodeUtf8(cn.value)).toBe('Nguyễn Văn An');
    const keyUsage = parsed.getExtension('keyUsage') as Record<string, boolean>;
    expect(keyUsage.digitalSignature && keyUsage.nonRepudiation).toBe(true);
    expect(parsed.getExtension('cRLDistributionPoints')).toBeFalsy();
  });

  it('round-trips a PKCS#12 keystore and signs pre-computed SHA-256 hashes', () => {
    const p12 = buildPkcs12(leaf, [root.certificatePem], 'pw-123456789', 'An');
    expect(() => openPkcs12(p12, 'wrong-password')).toThrow();
    const opened = openPkcs12(p12, 'pw-123456789');
    expect(opened.certificateChain).toHaveLength(2);
    expect(opened.certificateChain[0].equals(pemToDer(leaf.certificatePem))).toBe(true);

    const message = Buffer.from('signed attributes');
    const signature = rsaSignSha256Hash(
      opened.privateKeyPem,
      createHash('sha256').update(message).digest(),
    );
    const publicKey = createPublicKey(leaf.certificatePem);
    expect(verify('sha256', message, publicKey, signature)).toBe(true);
  });

  it('encrypts CA keys at rest', () => {
    const encrypted = encryptPrivateKeyPem(root.privateKeyPem, 'a-long-passphrase');
    expect(encrypted).toContain('ENCRYPTED PRIVATE KEY');
    expect(() => decryptPrivateKeyPem(encrypted, 'nope-nope-nope-nope')).toThrow();
    expect(decryptPrivateKeyPem(encrypted, 'a-long-passphrase')).toContain('RSA PRIVATE KEY');
  });
});
