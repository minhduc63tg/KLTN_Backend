/**
 * Read-only: downloads the stored files of PAdES contracts for the experiments.
 *
 *   npx tsx scripts/experiments/fetch-artifacts.ts <outDir> <CONTRACT-CODE> [...]
 *
 * For each contract it writes <code>/final.pdf (Df), <code>/source.<ext> (Ds, the signing version),
 * <code>/rev-<k>.pdf (every stored PAdES revision D(k)) and <code>/record.json with the
 * database identifiers and hashes the verification API and the experiments need.
 */
import 'dotenv/config';
import { createHash } from 'node:crypto';
import { mkdirSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { PrismaPg } from '@prisma/adapter-pg';
import { PrismaClient } from '../../src/generated/prisma/client.js';

async function download(url: string): Promise<Buffer> {
  const response = await fetch(url, { signal: AbortSignal.timeout(30_000) });
  if (!response.ok) throw new Error(`HTTP ${response.status} for ${url}`);
  return Buffer.from(await response.arrayBuffer());
}

const sha256 = (bytes: Buffer) => '0x' + createHash('sha256').update(bytes).digest('hex');

function extensionOf(bytes: Buffer): string {
  if (bytes.subarray(0, 4).toString('latin1') === '%PDF') return 'pdf';
  if (bytes[0] === 0x89 && bytes[1] === 0x50) return 'png';
  if (bytes[0] === 0xff && bytes[1] === 0xd8) return 'jpg';
  return 'bin';
}

export async function fetchArtifacts(prisma: PrismaClient, outDir: string, code: string) {
  const contract = await prisma.contract.findUnique({
    where: { code },
    include: {
      signingVersion: { include: { anchorItems: { include: { batch: true } } } },
      finalArtifact: { include: { anchorItems: { include: { batch: true } } } },
      signedPdfRevisions: { where: { appendixId: null }, orderBy: { revision: 'asc' } },
      signers: { select: { id: true } },
    },
  });
  if (!contract) throw new Error(`Contract ${code} not found.`);
  if (!contract.finalArtifact || !contract.signingVersion) {
    throw new Error(`Contract ${code} has no final artifact or signing version yet.`);
  }
  const dir = join(outDir, code);
  mkdirSync(dir, { recursive: true });

  const finalBytes = await download(contract.finalArtifact.fileUrl);
  const sourceBytes = await download(contract.signingVersion.fileUrl);
  const sourceFile = `source.${extensionOf(sourceBytes)}`;
  writeFileSync(join(dir, 'final.pdf'), finalBytes);
  writeFileSync(join(dir, sourceFile), sourceBytes);
  const revisions = [];
  for (const revision of contract.signedPdfRevisions) {
    const bytes = await download(revision.fileUrl);
    writeFileSync(join(dir, `rev-${revision.revision}.pdf`), bytes);
    revisions.push({
      revision: revision.revision,
      file: `rev-${revision.revision}.pdf`,
      hash: sha256(bytes),
      storedHash: revision.fileHash,
      bytes: bytes.length,
    });
  }

  const anchorOf = (items: Array<{ batch: { merkleRoot: string | null; txHash: string | null; blockNumber: bigint | null; status: string; strategy: string; executorAddress: string | null; onChainBatchId: bigint | null } }>) => {
    const batch = items.find((item) => item.batch.status === 'CONFIRMED')?.batch ?? items[0]?.batch;
    return batch
      ? {
          merkleRoot: batch.merkleRoot,
          txHash: batch.txHash,
          blockNumber: batch.blockNumber?.toString() ?? null,
          status: batch.status,
          strategy: batch.strategy,
          executor: batch.executorAddress,
          onChainBatchId: batch.onChainBatchId?.toString() ?? null,
        }
      : null;
  };

  const record = {
    code,
    contractId: contract.id,
    signatureFormat: contract.signatureFormat,
    signerCount: contract.signers.length,
    finalArtifactId: contract.finalArtifact.id,
    contractVersionId: contract.signingVersion.id,
    final: {
      file: 'final.pdf',
      bytes: finalBytes.length,
      hash: sha256(finalBytes),
      storedHash: contract.finalArtifact.fileHash,
      storedSourceHash: contract.finalArtifact.sourceFileHash,
      anchor: anchorOf(contract.finalArtifact.anchorItems),
    },
    source: {
      file: sourceFile,
      bytes: sourceBytes.length,
      hash: sha256(sourceBytes),
      storedHash: contract.signingVersion.fileHash,
      anchor: anchorOf(contract.signingVersion.anchorItems),
    },
    revisions,
  };
  writeFileSync(join(dir, 'record.json'), JSON.stringify(record, null, 2));
  return record;
}

async function main() {
  const [outDir, ...codes] = process.argv.slice(2);
  if (!outDir || codes.length === 0) {
    throw new Error('Usage: tsx scripts/experiments/fetch-artifacts.ts <outDir> <CODE> [...]');
  }
  const connectionString = process.env.DIRECT_URL ?? process.env.DATABASE_URL;
  if (!connectionString) throw new Error('DIRECT_URL or DATABASE_URL must be set.');
  const prisma = new PrismaClient({ adapter: new PrismaPg({ connectionString }) });
  try {
    for (const code of codes) {
      const record = await fetchArtifacts(prisma, outDir, code);
      console.log(
        `${code}: Df ${record.final.bytes} B (hash ${record.final.hash === record.final.storedHash ? 'ok' : 'MISMATCH'}), Ds ${record.source.bytes} B, ${record.revisions.length} revisions, anchor ${record.final.anchor?.txHash ?? '-'}`,
      );
    }
  } finally {
    await prisma.$disconnect();
  }
}

if (process.argv[1]?.endsWith('fetch-artifacts.ts')) {
  main().catch((error: unknown) => {
    console.error(error instanceof Error ? error.message : error);
    process.exit(1);
  });
}
