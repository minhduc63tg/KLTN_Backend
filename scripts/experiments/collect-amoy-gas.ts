/**
 * Collects every anchor of the registry on Polygon Amoy with its receipt (gas used, effective gas
 * price, fee), and tags each one with the off-chain record it belongs to (read-only).
 *
 *   npx tsx scripts/experiments/collect-amoy-gas.ts <resultsDir>
 *
 * Writes <resultsDir>/amoy_anchors.csv.
 */
import 'dotenv/config';
import { mkdirSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { PrismaPg } from '@prisma/adapter-pg';
import { ethers } from 'ethers';
import { PrismaClient } from '../../src/generated/prisma/client.js';
import { publishedExecutorsFromEnv, RegistryReader } from './independent-verify.js';
import { toCsv } from './run-verification.js';

async function main() {
  const resultsDir = process.argv[2] ?? 'D:/ContractHub_Overleaf/results';
  mkdirSync(resultsDir, { recursive: true });
  const provider = new ethers.JsonRpcProvider(process.env.BLOCKCHAIN_RPC_URL);
  const reader = new RegistryReader(
    process.env.BLOCKCHAIN_RPC_URL!,
    process.env.CONTRACT_ADDRESS!,
    Number(process.env.BLOCKCHAIN_DEPLOYMENT_BLOCK ?? 0),
  );
  const published = new Set(publishedExecutorsFromEnv().map((address) => address.toLowerCase()));
  const prisma = new PrismaClient({
    adapter: new PrismaPg({ connectionString: (process.env.DIRECT_URL ?? process.env.DATABASE_URL)! }),
  });
  try {
    const batches = await reader.allBatches();
    const seen = new Map<number, Awaited<ReturnType<RegistryReader['findAnchors']>>[number]>();
    for (const root of new Set(batches.map((batch) => batch.root))) {
      for (const anchor of await reader.findAnchors(root)) seen.set(anchor.batchId, anchor);
    }
    const rows: Array<Record<string, unknown>> = [];
    for (const batch of batches) {
      const anchor = seen.get(batch.batchId);
      let receipt: { gasUsed: bigint; gasPrice: bigint } | null = anchor?.txHash
        ? await provider.getTransactionReceipt(anchor.txHash)
        : null;
      if (!receipt && anchor?.txHash && anchor.blockNumber !== null) {
        // Public nodes only index recent transactions by hash (txlookuplimit): read the
        // receipts of the whole block instead, which needs no transaction index.
        const receipts = (await provider.send('eth_getBlockReceipts', [
          ethers.toQuantity(anchor.blockNumber),
        ])) as Array<{ transactionHash: string; gasUsed: string; effectiveGasPrice: string }>;
        const found = receipts.find(
          (item) => item.transactionHash.toLowerCase() === anchor.txHash!.toLowerCase(),
        );
        if (found) receipt = { gasUsed: BigInt(found.gasUsed), gasPrice: BigInt(found.effectiveGasPrice) };
      }
      const record = anchor?.txHash
        ? await prisma.anchorBatch.findFirst({
            where: { txHash: { equals: anchor.txHash, mode: 'insensitive' } },
            select: {
              strategy: true,
              itemCount: true,
              status: true,
              items: {
                select: {
                  contractVersion: { select: { contract: { select: { code: true } } } },
                  finalArtifact: { select: { contract: { select: { code: true } }, appendix: { select: { code: true } } } },
                  appendix: { select: { code: true } },
                },
              },
            },
          })
        : null;
      const codes = new Set(
        (record?.items ?? [])
          .map(
            (item) =>
              item.contractVersion?.contract.code ??
              item.finalArtifact?.contract?.code ??
              item.finalArtifact?.appendix?.code ??
              item.appendix?.code,
          )
          .filter((code): code is string => !!code),
      );
      const gasPrice = receipt?.gasPrice ?? 0n;
      rows.push({
        batchId: batch.batchId,
        blockNumber: anchor?.blockNumber ?? '',
        blockTime: new Date(batch.timestamp * 1000).toISOString(),
        executor: batch.executor,
        serviceWallet: published.has(batch.executor.toLowerCase()),
        txHash: anchor?.txHash ?? '',
        gasUsed: receipt?.gasUsed.toString() ?? '',
        gasPriceGwei: receipt ? ethers.formatUnits(gasPrice, 'gwei') : '',
        feePol: receipt ? ethers.formatEther(receipt.gasUsed * gasPrice) : '',
        inDatabase: record !== null,
        strategy: record?.strategy ?? '',
        itemCount: record?.itemCount ?? '',
        status: record?.status ?? '',
        codes: [...codes].join(' '),
      });
      console.log(
        `#${batch.batchId} ${new Date(batch.timestamp * 1000).toISOString()} gas=${receipt?.gasUsed ?? '?'} ${rows.at(-1)!.gasPriceGwei} gwei ${rows.at(-1)!.feePol} POL ${rows.at(-1)!.codes}`,
      );
    }
    writeFileSync(join(resultsDir, 'amoy_anchors.csv'), toCsv(rows));
    console.log(`${rows.length} anchors written.`);
  } finally {
    await prisma.$disconnect();
  }
}

main().catch((error: unknown) => {
  console.error(error instanceof Error ? error.stack : error);
  process.exit(1);
});
