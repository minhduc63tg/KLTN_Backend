import type { ConfigService } from '@nestjs/config';
import { existsSync, mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { createRootCa, pemToDer } from './ca-demo.js';
import {
  backendRootDirectory,
  CA_DEMO_FILES,
  CaDemoService,
  resolvePkiDirectory,
} from './ca-demo.service.js';

describe('CaDemoService trust anchors', () => {
  const current = createRootCa({ commonName: 'Current root (CA nội bộ)' }, 1);
  const previous = createRootCa({ commonName: 'Previous root (CA nội bộ)' }, 1);
  let directory: string;

  beforeAll(() => {
    directory = mkdtempSync(join(tmpdir(), 'kltn-pki-'));
    writeFileSync(join(directory, CA_DEMO_FILES.rootCertificate), current.certificatePem);
    mkdirSync(join(directory, CA_DEMO_FILES.previousRoots));
    writeFileSync(join(directory, CA_DEMO_FILES.previousRoots, 'old.crt'), previous.certificatePem);
  });
  afterAll(() => rmSync(directory, { recursive: true, force: true }));

  const service = (values: Record<string, string>) =>
    new CaDemoService({ get: (key: string) => values[key] } as unknown as ConfigService);

  it('serves the public root without the CA passphrase or private key', () => {
    const ca = service({ PKI_DIR: directory });
    expect(ca.getRootCertificatePem()).toBe(current.certificatePem);
  });

  it('trusts the current root and roots archived by pki:init --force', () => {
    const roots = service({ PKI_DIR: directory }).getTrustedRootCertificatesDer();
    expect(roots.map((der) => der.toString('hex'))).toEqual([
      pemToDer(current.certificatePem).toString('hex'),
      pemToDer(previous.certificatePem).toString('hex'),
    ]);
  });

  it('reports no trust anchor instead of throwing when the CA is missing', () => {
    const ca = service({ PKI_DIR: join(directory, 'missing') });
    expect(ca.getTrustedRootCertificatesDer()).toEqual([]);
    expect(() => ca.getRootCertificatePem()).toThrow();
  });

  it('resolves a relative PKI_DIR against the backend root when started elsewhere', () => {
    const root = backendRootDirectory();
    expect(existsSync(join(root, 'package.json'))).toBe(true);
    const originalCwd = process.cwd();
    try {
      process.chdir(directory);
      expect(resolvePkiDirectory('pki')).toBe(join(root, 'pki'));
      expect(resolvePkiDirectory(directory)).toBe(directory);
    } finally {
      process.chdir(originalCwd);
    }
  });
});
