/**
 * Creates the internal demo CA ("CA nội bộ") used for certificate-based PDF signatures:
 *   <PKI_DIR>/root-ca.crt            root certificate — import into Adobe Reader as trusted root
 *   <PKI_DIR>/root-ca.key.enc.pem    root private key, encrypted with CA_DEMO_KEY_PASSPHRASE
 *   <PKI_DIR>/tsa.crt / tsa.key.enc.pem  internal demo time-stamping authority (RFC 3161 fallback)
 *
 *   npm run pki:init            # refuses to overwrite an existing CA
 *   npm run pki:init -- --force # replaces it; every issued signer certificate becomes unusable
 */
import 'dotenv/config';
import { X509Certificate } from 'node:crypto';
import { copyFileSync, existsSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { resolve } from 'node:path';
import {
  createRootCa,
  encryptPrivateKeyPem,
  issueCertificate,
} from '../src/modules/digital-signature/pki/ca-demo.js';
import {
  CA_DEMO_FILES,
  CA_DEMO_ORGANIZATION,
  resolvePkiDirectory,
} from '../src/modules/digital-signature/pki/ca-demo.service.js';

const passphrase = process.env.CA_DEMO_KEY_PASSPHRASE?.trim();
if (!passphrase || passphrase.length < 16) {
  console.error('Set CA_DEMO_KEY_PASSPHRASE (at least 16 characters) in .env first.');
  process.exit(1);
}
const directory = resolvePkiDirectory(process.env.PKI_DIR);
const force = process.argv.includes('--force');
const rootCertificatePath = resolve(directory, CA_DEMO_FILES.rootCertificate);
if (existsSync(rootCertificatePath) && !force) {
  console.error(`A demo CA already exists in ${directory}. Re-run with --force to replace it.`);
  process.exit(1);
}
mkdirSync(directory, { recursive: true });
if (existsSync(rootCertificatePath)) {
  // Keep the replaced root as a verification-only trust anchor: PDFs it signed stay valid.
  const archive = resolve(directory, CA_DEMO_FILES.previousRoots);
  mkdirSync(archive, { recursive: true });
  const fingerprint = new X509Certificate(readFileSync(rootCertificatePath)).fingerprint256;
  const archived = resolve(archive, `${fingerprint.replace(/:/g, '').toLowerCase()}.crt`);
  copyFileSync(rootCertificatePath, archived);
  console.log(`Previous root archived to ${archived} (still trusted when verifying old PDFs).`);
}

const root = createRootCa(
  {
    commonName: 'KLTN Demo Root CA (CA nội bộ)',
    organization: CA_DEMO_ORGANIZATION,
    organizationalUnit: 'Demo only - not a licensed public CA',
    country: 'VN',
  },
  10,
);
const tsa = issueCertificate(
  root,
  {
    commonName: 'KLTN Demo Time-Stamping Authority (CA nội bộ)',
    organization: CA_DEMO_ORGANIZATION,
    country: 'VN',
  },
  { profile: 'TIME_STAMPING', validDays: 5 * 365 },
);

const keyFileOptions = { mode: 0o600 } as const;
writeFileSync(rootCertificatePath, root.certificatePem);
writeFileSync(
  resolve(directory, CA_DEMO_FILES.rootKey),
  encryptPrivateKeyPem(root.privateKeyPem, passphrase),
  keyFileOptions,
);
writeFileSync(resolve(directory, CA_DEMO_FILES.tsaCertificate), tsa.certificatePem);
writeFileSync(
  resolve(directory, CA_DEMO_FILES.tsaKey),
  encryptPrivateKeyPem(tsa.privateKeyPem, passphrase),
  keyFileOptions,
);

console.log(`Internal demo CA written to ${directory}`);
console.log(`Import ${rootCertificatePath} into the PDF reader as a trusted root.`);
if (force) {
  console.log(
    'Signer certificates from the previous root are re-issued on next use; readers must import the new root for new PDFs.',
  );
}
