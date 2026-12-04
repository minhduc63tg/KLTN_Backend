/**
 * Measured database-tampering scenarios on the experiment contracts (an attacker who controls the
 * server and its database, but cannot rewrite the chain). Every record changed is saved first and
 * restored right after the measurement; the restore is then checked with a normal verification.
 *
 *   npx tsx scripts/experiments/simulate-db-attacks.ts <dataDir> <resultsDir> [--api url]
 *
 * D1 (all contracts): the stored Df hash is replaced by the hash of the forged copy T4.
 * D2 (one contract):  D1 + leaf, proofs, root and txHash rewritten to an anchor of the forged pair
 *                     R' = P(Hs, Hf') written on-chain by a wallet that is NOT a service wallet.
 * D3 (one contract):  as D2, but R' is anchored by the service wallet itself (stolen key): the
 *                     server-side verification passes; the forgery is exposed only by comparing
 *                     the independent verification of the original and of the forged file.
 */
import 'dotenv/config';
import { X509Certificate } from 'node:crypto';
import { mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { PrismaPg } from '@prisma/adapter-pg';
import { ethers } from 'ethers';
import { PrismaClient } from '../../src/generated/prisma/client.js';
import type { DatasetEntry } from './build-dataset.js';
import {
  hashPair,
  publishedExecutorsFromEnv,
  RegistryReader,
  sha256Hex,
  verifyIndependently,
} from './independent-verify.js';
import { flattenChecks, login, toCsv, verifyViaApi } from './run-verification.js';

const REGISTRY_ABI = [
  'function anchorBatch(bytes32 merkleRoot) external returns (uint256)',
  'event BatchAnchored(uint256 indexed batchId, bytes32 indexed merkleRoot, uint256 timestamp, address indexed executor)',
];

interface OnChainAnchor {
  txHash: string;
  blockNumber: bigint;
  blockHash: string;
  executor: string;
  batchId: bigint;
  gasUsed: bigint;
  fee: bigint;
}

async function anchorOnChain(wallet: ethers.Wallet, root: string): Promise<OnChainAnchor> {
  const registry = new ethers.Contract(process.env.CONTRACT_ADDRESS!, REGISTRY_ABI, wallet);
  const tx = (await registry.anchorBatch(root)) as ethers.ContractTransactionResponse;
  const receipt = (await tx.wait(3))!;
  const event = receipt.logs
    .map((log) => {
      try {
        return registry.interface.parseLog(log);
      } catch {
        return null;
      }
    })
    .find((parsed) => parsed?.name === 'BatchAnchored');
  return {
    txHash: receipt.hash,
    blockNumber: BigInt(receipt.blockNumber),
    blockHash: receipt.blockHash,
    executor: wallet.address,
    batchId: BigInt(event!.args.batchId),
    gasUsed: receipt.gasUsed,
    fee: receipt.gasUsed * receipt.gasPrice,
  };
}

async function main() {
  const args = process.argv.slice(2);
  const positional = args.filter((arg, i) => !arg.startsWith('--') && !args[i - 1]?.startsWith('--'));
  const dataDir = positional[0] ?? 'D:/KLTN_25/experiment-data';
  const resultsDir = positional[1] ?? 'D:/ContractHub_Overleaf/results';
  const api = args.includes('--api') ? args[args.indexOf('--api') + 1] : 'http://localhost:3100/api/v1';
  mkdirSync(resultsDir, { recursive: true });
  const manifest = (JSON.parse(readFileSync(join(dataDir, 'manifest.json'), 'utf8')) as DatasetEntry[]).filter(
    (entry) => entry.done,
  );
  const { password } = JSON.parse(readFileSync(join(dataDir, 'accounts.json'), 'utf8')) as { password: string };
  const token = await login(api, password);
  const connectionString = process.env.DIRECT_URL ?? process.env.DATABASE_URL;
  const prisma = new PrismaClient({ adapter: new PrismaPg({ connectionString: connectionString! }) });
  const provider = new ethers.JsonRpcProvider(process.env.BLOCKCHAIN_RPC_URL);
  const serviceWallet = new ethers.Wallet(process.env.BLOCKCHAIN_PRIVATE_KEY!, provider);
  const rootDer = Buffer.from(
    new X509Certificate(readFileSync(join(process.env.PKI_DIR ?? 'pki', 'root-ca.crt'))).raw,
  );
  const rows: Array<Record<string, unknown>> = [];
  const onChain: Record<string, unknown> = {};

  const files = (entry: DatasetEntry) => ({
    original: readFileSync(join(dataDir, 'files', entry.code, 'final.pdf')),
    forged: readFileSync(join(dataDir, 'variants', entry.code, 'Df-T4.pdf')),
    forgedPath: join(dataDir, 'variants', entry.code, 'Df-T4.pdf'),
    originalPath: join(dataDir, 'files', entry.code, 'final.pdf'),
  });

  const measure = async (scenario: string, entry: DatasetEntry, upload: 'T0' | 'T4', bytes: Buffer) => {
    const { result, ms } = await verifyViaApi(api, token, 'final', entry.finalArtifactId!, bytes);
    const row = { scenario, code: entry.code, upload, ...flattenChecks(result), latencyMs: Math.round(ms) };
    rows.push(row);
    console.log(
      `${scenario} ${entry.code} upload=${upload} verified=${row.verified} ${row.blockchainStatus} c1=${row.c1} c2=${row.c2} c3=${row.c3} c4=${row.c4} c5=${row.c5} ex=${row.executorTrusted} c6=${row.c6}`,
    );
    return row;
  };

  /** Loads everything the scenarios rewrite, so it can be restored exactly. */
  const snapshot = async (entry: DatasetEntry) => {
    const artifact = await prisma.finalSignedArtifact.findUniqueOrThrow({
      where: { id: entry.finalArtifactId! },
      select: { id: true, fileHash: true, sourceFileHash: true },
    });
    const finalItem = await prisma.anchorItem.findFirstOrThrow({
      where: { finalArtifactId: artifact.id, batch: { status: 'CONFIRMED' } },
      select: { id: true, batchId: true, leafHash: true, merkleProof: true },
    });
    const sourceItem = await prisma.anchorItem.findFirstOrThrow({
      where: { batchId: finalItem.batchId, contractVersionId: { not: null } },
      select: { id: true, leafHash: true, merkleProof: true },
    });
    const batch = await prisma.anchorBatch.findUniqueOrThrow({
      where: { id: finalItem.batchId },
      select: {
        id: true,
        merkleRoot: true,
        txHash: true,
        blockNumber: true,
        blockHash: true,
        executorAddress: true,
        onChainBatchId: true,
        nextCheckAt: true,
      },
    });
    writeFileSync(
      join(dataDir, `db-backup-${entry.code}.json`),
      JSON.stringify({ artifact, finalItem, sourceItem, batch }, (_, v) => (typeof v === 'bigint' ? v.toString() : v), 2),
    );
    return { artifact, finalItem, sourceItem, batch };
  };

  const restore = async (saved: Awaited<ReturnType<typeof snapshot>>) => {
    await prisma.$transaction([
      prisma.finalSignedArtifact.update({ where: { id: saved.artifact.id }, data: { fileHash: saved.artifact.fileHash } }),
      prisma.anchorItem.update({
        where: { id: saved.finalItem.id },
        data: { leafHash: saved.finalItem.leafHash, merkleProof: saved.finalItem.merkleProof as object },
      }),
      prisma.anchorItem.update({
        where: { id: saved.sourceItem.id },
        data: { leafHash: saved.sourceItem.leafHash, merkleProof: saved.sourceItem.merkleProof as object },
      }),
      prisma.anchorBatch.update({
        where: { id: saved.batch.id },
        data: {
          merkleRoot: saved.batch.merkleRoot,
          txHash: saved.batch.txHash,
          blockNumber: saved.batch.blockNumber,
          blockHash: saved.batch.blockHash,
          executorAddress: saved.batch.executorAddress,
          onChainBatchId: saved.batch.onChainBatchId,
          nextCheckAt: saved.batch.nextCheckAt,
        },
      }),
    ]);
  };

  /** D2/D3: rewrite the whole off-chain record consistently onto the forged anchor. */
  const rewriteToForgedAnchor = async (
    saved: Awaited<ReturnType<typeof snapshot>>,
    forgedHash: string,
    root: string,
    anchor: OnChainAnchor,
  ) => {
    const swap = (proof: unknown) =>
      JSON.parse(JSON.stringify(proof).split(saved.artifact.fileHash).join(forgedHash)) as object;
    await prisma.$transaction([
      prisma.finalSignedArtifact.update({ where: { id: saved.artifact.id }, data: { fileHash: forgedHash } }),
      prisma.anchorItem.update({ where: { id: saved.finalItem.id }, data: { leafHash: forgedHash } }),
      prisma.anchorItem.update({
        where: { id: saved.sourceItem.id },
        data: { merkleProof: swap(saved.sourceItem.merkleProof) },
      }),
      prisma.anchorBatch.update({
        where: { id: saved.batch.id },
        data: {
          merkleRoot: root,
          txHash: anchor.txHash,
          blockNumber: anchor.blockNumber,
          blockHash: anchor.blockHash,
          executorAddress: anchor.executor,
          onChainBatchId: anchor.batchId,
          // Keep the reconciliation worker off this batch while it is rewritten.
          nextCheckAt: new Date(Date.now() + 3_600_000),
        },
      }),
    ]);
  };

  try {
    // ---- D1: only the stored Df hash is replaced (all contracts, no chain cost).
    for (const entry of manifest) {
      const { original, forged } = files(entry);
      const saved = await snapshot(entry);
      try {
        await prisma.finalSignedArtifact.update({
          where: { id: saved.artifact.id },
          data: { fileHash: sha256Hex(forged) },
        });
        await measure('D1', entry, 'T4', forged);
        await measure('D1', entry, 'T0', original);
      } finally {
        await restore(saved);
      }
      const check = await measure('restored', entry, 'T0', original);
      if (!check.verified) throw new Error(`${entry.code} did not verify after restore.`);
    }

    const pick = (code: string) => manifest.find((entry) => entry.code === code) ?? manifest[0];
    const scenarios: Array<{ name: 'D2' | 'D3'; entry: DatasetEntry }> = [
      { name: 'D2', entry: pick('EXP-2026-006') },
      { name: 'D3', entry: pick('EXP-2026-002') },
    ];
    for (const { name, entry } of scenarios) {
      const { original, forged, forgedPath, originalPath } = files(entry);
      const saved = await snapshot(entry);
      const forgedHash = sha256Hex(forged);
      const root = hashPair(saved.artifact.sourceFileHash, forgedHash);
      let wallet = serviceWallet;
      if (name === 'D2') {
        // A wallet that anyone could create: funded only to pay its own gas.
        wallet = ethers.Wallet.createRandom().connect(provider) as unknown as ethers.Wallet;
        const funding = await serviceWallet.sendTransaction({ to: wallet.address, value: ethers.parseEther('0.05') });
        await funding.wait(2);
        onChain.D2_foreignWallet = wallet.address;
        onChain.D2_fundingTx = funding.hash;
      }
      const anchor = await anchorOnChain(wallet, root);
      onChain[`${name}_anchor`] = {
        code: entry.code,
        merkleRoot: root,
        ...Object.fromEntries(Object.entries(anchor).map(([k, v]) => [k, typeof v === 'bigint' ? v.toString() : v])),
      };
      console.log(`${name}: R' ${root} anchored by ${anchor.executor} in tx ${anchor.txHash}`);
      try {
        await rewriteToForgedAnchor(saved, forgedHash, root, anchor);
        await measure(name, entry, 'T4', forged);
        await measure(name, entry, 'T0', original);
      } finally {
        await restore(saved);
      }
      const check = await measure('restored', entry, 'T0', original);
      if (!check.verified) throw new Error(`${entry.code} did not verify after restore.`);

      // Backend-free view of the same two files.
      const reader = new RegistryReader(
        process.env.BLOCKCHAIN_RPC_URL!,
        process.env.CONTRACT_ADDRESS!,
        Number(process.env.BLOCKCHAIN_DEPLOYMENT_BLOCK ?? 0),
      );
      onChain[`${name}_independent`] = {
        original: await verifyIndependently(originalPath, reader, [rootDer], publishedExecutorsFromEnv()),
        forged: await verifyIndependently(forgedPath, reader, [rootDer], publishedExecutorsFromEnv()),
      };

      if (name === 'D2') {
        // Return what is left of the funding to the service wallet.
        const balance = await provider.getBalance(wallet.address);
        const fee = await provider.getFeeData();
        const gasPrice = (fee.maxFeePerGas ?? fee.gasPrice ?? 0n) * 2n;
        const value = balance - 21_000n * gasPrice;
        if (value > 0n) {
          const back = await wallet.sendTransaction({
            to: serviceWallet.address,
            value,
            gasLimit: 21_000n,
            maxFeePerGas: gasPrice,
            maxPriorityFeePerGas: fee.maxPriorityFeePerGas ?? gasPrice / 2n,
          });
          await back.wait(1);
          onChain.D2_refundTx = back.hash;
        }
      }
    }
  } finally {
    writeFileSync(join(resultsDir, 'db_attack_cases.csv'), toCsv(rows));
    writeFileSync(join(resultsDir, 'db_attack_chain.json'), JSON.stringify(onChain, null, 2));
    await prisma.$disconnect();
  }
  console.log(`${rows.length} rows written.`);
}

main().catch((error: unknown) => {
  console.error(error instanceof Error ? error.stack : error);
  process.exit(1);
});
