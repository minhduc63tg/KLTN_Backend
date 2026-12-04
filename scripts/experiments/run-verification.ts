/**
 * Runs every verification case once through the real API, then measures latency.
 *
 *   npx tsx scripts/experiments/run-verification.ts <dataDir> <resultsDir> [--api url] [--reps 10]
 *
 * 1. Each case of <dataDir>/cases.json is uploaded exactly once to
 *    POST /blockchain/verify/{final-artifact|contract-version}/:id/file; the checks c1-c6, the
 *    executor check and the verdict are written to <resultsDir>/verification_cases.csv, together
 *    with the result of the backend-free verification (independent-verify.ts) for Df files.
 * 2. Latency: every original Df (T0) is verified <reps> more times; the client-side time is split
 *    into SHA-256 hashing and PAdES validation (both re-run locally on the same file) and the
 *    remainder (database, RPC and transport). Written to <resultsDir>/latency_runs.csv.
 */
import 'dotenv/config';
import { createHash, X509Certificate } from 'node:crypto';
import { mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { basename, join } from 'node:path';
import { verifyPdfSignatures } from '../../src/modules/digital-signature/verify/pdf-signature-verifier.js';
import { publishedExecutorsFromEnv, RegistryReader, verifyIndependently } from './independent-verify.js';
import type { VerificationCase } from './make-variants.js';

const ACCOUNT_EMAIL = 'exp.owner@example.com';

export interface ApiVerification {
  verified: boolean;
  blockchainStatus: string;
  uploadedFileHash: string | null;
  chainTimestamp: string | null;
  executor: string | null;
  checks: {
    uploadedFileMatchesArtifact?: boolean | null;
    uploadedFileMatchesVersion?: boolean | null;
    fileHashMatchesAnchor: boolean;
    merkleProofValid: boolean;
    transactionConfirmed: boolean;
    onChainRootMatches: boolean | null;
    executorTrusted: boolean | null;
    pdfSignaturesValid?: boolean | null;
  };
}

export async function login(api: string, password: string): Promise<string> {
  const response = await fetch(`${api}/auth/login`, {
    method: 'POST',
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify({ email: ACCOUNT_EMAIL, password }),
  });
  if (!response.ok) throw new Error(`login -> HTTP ${response.status}`);
  return ((await response.json()) as { accessToken: string }).accessToken;
}

export async function verifyViaApi(
  api: string,
  token: string,
  target: 'final' | 'source',
  recordId: string,
  file: Buffer,
): Promise<{ result: ApiVerification; ms: number }> {
  const form = new FormData();
  form.append('file', new Blob([new Uint8Array(file)], { type: 'application/pdf' }), 'upload.pdf');
  const path =
    target === 'final'
      ? `/blockchain/verify/final-artifact/${recordId}/file`
      : `/blockchain/verify/contract-version/${recordId}/file`;
  const started = performance.now();
  const response = await fetch(`${api}${path}`, {
    method: 'POST',
    headers: { authorization: `Bearer ${token}` },
    body: form,
  });
  const text = await response.text();
  const ms = performance.now() - started;
  if (!response.ok) throw new Error(`${path} -> HTTP ${response.status}: ${text.slice(0, 300)}`);
  return { result: JSON.parse(text) as ApiVerification, ms };
}

const csvValue = (value: unknown) =>
  value === null || value === undefined ? '' : String(value).includes(',') ? `"${String(value)}"` : String(value);

export function toCsv(rows: Array<Record<string, unknown>>): string {
  const header = Object.keys(rows[0]);
  return [header.join(','), ...rows.map((row) => header.map((key) => csvValue(row[key])).join(','))].join('\n') + '\n';
}

export function flattenChecks(result: ApiVerification) {
  const checks = result.checks;
  return {
    c1: checks.uploadedFileMatchesArtifact ?? checks.uploadedFileMatchesVersion ?? null,
    c2: checks.fileHashMatchesAnchor,
    c3: checks.merkleProofValid,
    c4: checks.transactionConfirmed,
    c5: checks.onChainRootMatches,
    executorTrusted: checks.executorTrusted,
    c6: checks.pdfSignaturesValid ?? null,
    verified: result.verified,
    blockchainStatus: result.blockchainStatus,
  };
}

async function main() {
  const args = process.argv.slice(2);
  const positional = args.filter((arg, i) => !arg.startsWith('--') && !args[i - 1]?.startsWith('--'));
  const dataDir = positional[0] ?? 'D:/KLTN_25/experiment-data';
  const resultsDir = positional[1] ?? 'D:/ContractHub_Overleaf/results';
  const api = args.includes('--api') ? args[args.indexOf('--api') + 1] : 'http://localhost:3100/api/v1';
  const reps = args.includes('--reps') ? Number(args[args.indexOf('--reps') + 1]) : 10;
  mkdirSync(resultsDir, { recursive: true });

  const { password } = JSON.parse(readFileSync(join(dataDir, 'accounts.json'), 'utf8')) as { password: string };
  const token = await login(api, password);
  const cases = JSON.parse(readFileSync(join(dataDir, 'cases.json'), 'utf8')) as VerificationCase[];
  const rootDer = Buffer.from(
    new X509Certificate(readFileSync(join(process.env.PKI_DIR ?? 'pki', 'root-ca.crt'))).raw,
  );
  const reader = new RegistryReader(
    process.env.BLOCKCHAIN_RPC_URL!,
    process.env.CONTRACT_ADDRESS!,
    Number(process.env.BLOCKCHAIN_DEPLOYMENT_BLOCK ?? 0),
  );

  // 1. One verification per case.
  const rows: Array<Record<string, unknown>> = [];
  for (const item of cases) {
    const bytes = readFileSync(item.file);
    const { result, ms } = await verifyViaApi(api, token, item.target, item.recordId, bytes);
    const independent =
      item.target === 'final'
        ? await verifyIndependently(item.file, reader, [rootDer], publishedExecutorsFromEnv())
        : null;
    const row = {
      caseId: item.caseId,
      code: item.code,
      size: item.size,
      signers: item.signers,
      target: item.target === 'final' ? 'Df' : 'Ds',
      type: item.type,
      bytes: item.bytes,
      ...flattenChecks(result),
      latencyMs: Math.round(ms),
      indepAnchored: independent ? independent.anchors.length > 0 : '',
      indepAnchorTime: independent?.anchors[0]?.blockTime ?? '',
      indepSignaturesValid: independent ? independent.signaturesValid : '',
      indepTitle: independent?.documentTitle ?? '',
      indepLastTsa: independent?.lastTimestamp ?? '',
    };
    rows.push(row);
    console.log(
      `${item.caseId.padEnd(22)} verified=${String(row.verified).padEnd(5)} ${row.blockchainStatus.padEnd(18)} c1=${row.c1} c2=${row.c2} c3=${row.c3} c4=${row.c4} c5=${row.c5} ex=${row.executorTrusted} c6=${row.c6} ${row.latencyMs} ms`,
    );
  }
  writeFileSync(join(resultsDir, 'verification_cases.csv'), toCsv(rows));

  // 2. Latency of the original final PDFs, split into hashing / PAdES / remainder.
  const latency: Array<Record<string, unknown>> = [];
  for (const item of cases.filter((c) => c.target === 'final' && c.type === 'T0')) {
    const bytes = readFileSync(item.file);
    for (let rep = 0; rep < reps; rep += 1) {
      const { result, ms } = await verifyViaApi(api, token, 'final', item.recordId, bytes);
      let started = performance.now();
      createHash('sha256').update(bytes).digest();
      const hashMs = performance.now() - started;
      started = performance.now();
      await verifyPdfSignatures(bytes, [rootDer]);
      const padesMs = performance.now() - started;
      latency.push({
        code: item.code,
        size: item.size,
        signers: item.signers,
        bytes: item.bytes,
        rep: rep + 1,
        verified: result.verified,
        totalMs: Math.round(ms),
        hashMs: hashMs.toFixed(2),
        padesMs: padesMs.toFixed(1),
        restMs: Math.round(ms - hashMs - padesMs),
      });
    }
    console.log(`latency ${basename(item.code)} done`);
  }
  writeFileSync(join(resultsDir, 'latency_runs.csv'), toCsv(latency));
  console.log(`${rows.length} cases, ${latency.length} latency runs written to ${resultsDir}`);
}

if (process.argv[1]?.endsWith('run-verification.ts')) {
  main().catch((error: unknown) => {
    console.error(error instanceof Error ? error.message : error);
    process.exit(1);
  });
}
