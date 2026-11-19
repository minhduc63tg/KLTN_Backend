/**
 * Re-encrypts the internal demo CA private keys with a new passphrase. The root and TSA
 * certificates stay the same, so PDF readers keep trusting the root and signed PDFs stay valid.
 *
 *   CA_DEMO_KEY_PASSPHRASE_OLD="<current>" CA_DEMO_KEY_PASSPHRASE="<new>" npm run pki:rotate-passphrase
 *
 * (or set both in .env, run, then delete CA_DEMO_KEY_PASSPHRASE_OLD).
 */
import 'dotenv/config';
import { copyFileSync, existsSync, readFileSync, writeFileSync } from 'node:fs';
import { resolve } from 'node:path';
import {
  decryptPrivateKeyPem,
  encryptPrivateKeyPem,
} from '../src/modules/digital-signature/pki/ca-demo.js';
import {
  CA_DEMO_FILES,
  resolvePkiDirectory,
} from '../src/modules/digital-signature/pki/ca-demo.service.js';

const oldPassphrase = process.env.CA_DEMO_KEY_PASSPHRASE_OLD?.trim();
const newPassphrase = process.env.CA_DEMO_KEY_PASSPHRASE?.trim();
if (!oldPassphrase || !newPassphrase) {
  console.error('Set CA_DEMO_KEY_PASSPHRASE_OLD (current) and CA_DEMO_KEY_PASSPHRASE (new).');
  process.exit(1);
}
if (newPassphrase.length < 16 || newPassphrase === oldPassphrase) {
  console.error('The new passphrase must be at least 16 characters and differ from the old one.');
  process.exit(1);
}

const directory = resolvePkiDirectory(process.env.PKI_DIR);
const keyFiles = [CA_DEMO_FILES.rootKey, CA_DEMO_FILES.tsaKey].map((file) =>
  resolve(directory, file),
);
// Decrypt everything first: nothing is written unless the old passphrase opens every key.
const decrypted = keyFiles.map((path) => {
  if (!existsSync(path)) {
    console.error(`Missing ${path}. Run npm run pki:init first.`);
    process.exit(1);
  }
  try {
    return decryptPrivateKeyPem(readFileSync(path, 'utf8'), oldPassphrase);
  } catch {
    console.error(`CA_DEMO_KEY_PASSPHRASE_OLD does not open ${path}.`);
    process.exit(1);
  }
});
keyFiles.forEach((path, index) => {
  copyFileSync(path, `${path}.bak`);
  writeFileSync(path, encryptPrivateKeyPem(decrypted[index], newPassphrase), { mode: 0o600 });
  // Prove the re-encrypted file opens with the new passphrase.
  decryptPrivateKeyPem(readFileSync(path, 'utf8'), newPassphrase);
  console.log(`Re-encrypted ${path} (backup: ${path}.bak).`);
});
console.log(
  'Done. Update CA_DEMO_KEY_PASSPHRASE wherever the API runs (e.g. Render) and re-upload both .key.enc.pem files, then delete the .bak files and CA_DEMO_KEY_PASSPHRASE_OLD.',
);
