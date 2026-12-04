/**
 * Independent verification of a final signed PDF (Df), without the backend or its database.
 *
 *   npx tsx scripts/experiments/independent-verify.ts <final.pdf> [more.pdf ...]
 *     [--rpc <url>] [--contract <address>] [--root <root-ca.crt>] [--json <out.json>]
 *
 * Everything the check needs is either inside Df or public:
 *  1. Df embeds the exact frozen source file (source-document.*) inside its signed content, so
 *     Hs = SHA-256(embedded source) and Hf = SHA-256(Df) are both recomputed from Df alone.
 *  2. R = P(Hs, Hf) with the backend's pair function (SHA-256 over the UTF-8 concatenation of the
 *     two lowercase unprefixed hex hashes).
 *  3. Every batch of the public ContractRegistry is read with getBatch(); a batch whose root is R
 *     proves that this exact pair was anchored no later than that block's time. The anchoring
 *     transaction is then located through the BatchAnchored event (merkleRoot is indexed).
 *  4. PAdES signatures are verified offline against the published internal CA root.
 *
 * Defaults come from the backend .env (BLOCKCHAIN_RPC_URL, CONTRACT_ADDRESS, PKI_DIR) when present.
 */
import 'dotenv/config';
import { createHash, X509Certificate } from 'node:crypto';
import { readFileSync, writeFileSync } from 'node:fs';
import { basename, join } from 'node:path';
import { ethers } from 'ethers';
import {
  decodePDFRawStream,
  PDFArray,
  PDFDict,
  PDFDocument,
  PDFHexString,
  PDFName,
  PDFRawStream,
  PDFString,
} from 'pdf-lib';
import { verifyPdfSignatures } from '../../src/modules/digital-signature/verify/pdf-signature-verifier.js';

const REGISTRY_ABI = [
  'function getBatchCount() external view returns (uint256)',
  'function getBatch(uint256 batchId) external view returns (bytes32 merkleRoot, uint256 timestamp, address executor)',
  'event BatchAnchored(uint256 indexed batchId, bytes32 indexed merkleRoot, uint256 timestamp, address indexed executor)',
] as const;

export interface IndependentAnchor {
  batchId: number;
  blockTime: string;
  executor: string;
  txHash: string | null;
  blockNumber: number | null;
  /** The executor is one of the published service wallets (null: no list given). */
  executorTrusted?: boolean | null;
}

export interface IndependentReport {
  file: string;
  documentTitle: string | null;
  finalHash: string;
  sourceAttachment: string | null;
  sourceHash: string | null;
  merkleRoot: string | null;
  anchors: IndependentAnchor[];
  signatureCount: number;
  signaturesValid: boolean;
  modifiedAfterLastSignature: boolean;
  lastTimestamp: string | null;
  signatures: Array<{
    signerName: string | null;
    timestampTime: string | null;
    timestampValid: boolean | null;
    integrityValid: boolean;
    chainTrusted: boolean;
  }>;
  /**
   * Df is anchored (by a published service wallet when a list is given) and its signatures are
   * valid: the whole check passed without the backend.
   */
  verified: boolean;
}

export function sha256Hex(bytes: Uint8Array): string {
  return '0x' + createHash('sha256').update(bytes).digest('hex');
}

/** Same pair function as MerkleService.hashPair (v1 anchors). */
export function hashPair(left: string, right: string): string {
  const strip = (hash: string) => hash.trim().toLowerCase().replace(/^0x/, '');
  return '0x' + createHash('sha256').update(strip(left) + strip(right), 'utf8').digest('hex');
}

/** Exact bytes of the embedded frozen source file (source-document.pdf|png|jpg), if any. */
export async function extractEmbeddedSource(
  pdfBytes: Uint8Array,
): Promise<{ name: string; bytes: Uint8Array } | null> {
  const doc = await PDFDocument.load(pdfBytes, { updateMetadata: false, ignoreEncryption: true });
  const names = doc.catalog.lookupMaybe(PDFName.of('Names'), PDFDict);
  const embedded = names?.lookupMaybe(PDFName.of('EmbeddedFiles'), PDFDict);
  if (!embedded) return null;
  const entries: Array<[string, PDFDict]> = [];
  const visit = (node: PDFDict) => {
    const kids = node.lookupMaybe(PDFName.of('Kids'), PDFArray);
    for (let i = 0; i < (kids?.size() ?? 0); i += 1) {
      const kid = kids!.lookup(i);
      if (kid instanceof PDFDict) visit(kid);
    }
    const list = node.lookupMaybe(PDFName.of('Names'), PDFArray);
    for (let i = 0; i + 1 < (list?.size() ?? 0); i += 2) {
      const key = list!.lookup(i);
      const spec = list!.lookup(i + 1);
      if ((key instanceof PDFString || key instanceof PDFHexString) && spec instanceof PDFDict) {
        entries.push([key.decodeText(), spec]);
      }
    }
  };
  visit(embedded);
  const match = entries.find(([name]) => /^source-document\.(pdf|png|jpg)$/.test(name));
  if (!match) return null;
  const ef = match[1].lookupMaybe(PDFName.of('EF'), PDFDict);
  const stream = ef?.lookup(PDFName.of('F'));
  if (!(stream instanceof PDFRawStream)) return null;
  return { name: match[0], bytes: decodePDFRawStream(stream).decode() };
}

/** Smallest block whose timestamp is >= target (binary search, ~22 RPC calls on Amoy). */
async function findBlockByTime(
  provider: ethers.JsonRpcProvider,
  target: number,
  low: number,
  high: number,
): Promise<number> {
  while (low < high) {
    const mid = Math.floor((low + high) / 2);
    const block = await provider.getBlock(mid);
    if (!block) throw new Error(`Block ${mid} is unavailable.`);
    if (block.timestamp < target) low = mid + 1;
    else high = mid;
  }
  return low;
}

export class RegistryReader {
  private readonly provider: ethers.JsonRpcProvider;
  private readonly registry: ethers.Contract;
  private batches: Array<{ batchId: number; root: string; timestamp: number; executor: string }> | null =
    null;
  private readonly located = new Map<number, IndependentAnchor>();

  /** Forget the cached batch list (after new anchors were written). */
  refresh(): void {
    this.batches = null;
  }

  constructor(
    rpcUrl: string,
    private readonly contractAddress: string,
    private readonly deploymentBlock: number,
  ) {
    this.provider = new ethers.JsonRpcProvider(rpcUrl);
    this.registry = new ethers.Contract(contractAddress, REGISTRY_ABI, this.provider);
  }

  /** Reads every batch once from contract storage; independent of any off-chain record. */
  async allBatches() {
    if (this.batches) return this.batches;
    const count = Number(await this.registry.getBatchCount());
    const batches = [];
    for (let batchId = 1; batchId <= count; batchId += 1) {
      const [root, timestamp, executor] = await this.registry.getBatch(batchId);
      batches.push({
        batchId,
        root: String(root).toLowerCase(),
        timestamp: Number(timestamp),
        executor: String(executor),
      });
    }
    this.batches = batches;
    return batches;
  }

  async findAnchors(merkleRoot: string): Promise<IndependentAnchor[]> {
    const matches = (await this.allBatches()).filter(
      (batch) => batch.root === merkleRoot.toLowerCase(),
    );
    const anchors: IndependentAnchor[] = [];
    const latest = await this.provider.getBlockNumber();
    for (const batch of matches) {
      const cached = this.located.get(batch.batchId);
      if (cached) {
        anchors.push(cached);
        continue;
      }
      let txHash: string | null = null;
      let blockNumber: number | null = null;
      try {
        const block = await findBlockByTime(
          this.provider,
          batch.timestamp,
          this.deploymentBlock,
          latest,
        );
        const logs = await this.registry.queryFilter(
          this.registry.filters.BatchAnchored(batch.batchId, merkleRoot),
          block,
          Math.min(block + 2, latest),
        );
        if (logs[0]) {
          txHash = logs[0].transactionHash;
          blockNumber = logs[0].blockNumber;
        }
      } catch {
        // The storage record already proves the anchor; the tx hash is only a convenience.
      }
      const anchor = {
        batchId: batch.batchId,
        blockTime: new Date(batch.timestamp * 1000).toISOString(),
        executor: batch.executor,
        txHash,
        blockNumber,
      };
      if (txHash) this.located.set(batch.batchId, anchor);
      anchors.push(anchor);
    }
    return anchors;
  }
}

export async function verifyIndependently(
  file: string,
  reader: RegistryReader,
  trustedRootsDer: Buffer[],
  trustedExecutors: string[] = [],
): Promise<IndependentReport> {
  const bytes = readFileSync(file);
  const finalHash = sha256Hex(bytes);
  const source = await extractEmbeddedSource(bytes);
  const sourceHash = source ? sha256Hex(source.bytes) : null;
  const merkleRoot = sourceHash ? hashPair(sourceHash, finalHash) : null;
  const published = new Set(trustedExecutors.map((address) => address.toLowerCase()));
  const anchors = (merkleRoot ? await reader.findAnchors(merkleRoot) : []).map((anchor) => ({
    ...anchor,
    executorTrusted: published.size > 0 ? published.has(anchor.executor.toLowerCase()) : null,
  }));
  const pdf = await verifyPdfSignatures(bytes, trustedRootsDer);
  const doc = await PDFDocument.load(bytes, { updateMetadata: false, ignoreEncryption: true });
  const timestamps = pdf.signatures
    .map((signature) => signature.timestampTime)
    .filter((time): time is Date => time !== null)
    .sort((a, b) => a.getTime() - b.getTime());
  const signaturesValid =
    pdf.signatureCount > 0 &&
    pdf.allSignaturesValid &&
    !pdf.modifiedAfterLastSignature &&
    pdf.signatures.every((signature) => signature.timestampValid !== false);
  return {
    file: basename(file),
    documentTitle: doc.getTitle() ?? null,
    finalHash,
    sourceAttachment: source?.name ?? null,
    sourceHash,
    merkleRoot,
    anchors,
    signatureCount: pdf.signatureCount,
    signaturesValid,
    modifiedAfterLastSignature: pdf.modifiedAfterLastSignature,
    lastTimestamp: timestamps.at(-1)?.toISOString() ?? null,
    signatures: pdf.signatures.map((signature) => ({
      signerName: signature.signerName,
      timestampTime: signature.timestampTime?.toISOString() ?? null,
      timestampValid: signature.timestampValid,
      integrityValid: signature.integrityValid,
      chainTrusted: signature.chainTrusted,
    })),
    verified: anchors.some((anchor) => anchor.executorTrusted !== false) && signaturesValid,
  };
}

/**
 * The published service wallet(s). In this environment they are read from the backend .env
 * (BLOCKCHAIN_TRUSTED_EXECUTORS and the address of BLOCKCHAIN_PRIVATE_KEY); an outside verifier
 * passes the published addresses with --executors instead.
 */
export function publishedExecutorsFromEnv(): string[] {
  const listed = (process.env.BLOCKCHAIN_TRUSTED_EXECUTORS ?? '').split(',').map((a) => a.trim());
  const key = process.env.BLOCKCHAIN_PRIVATE_KEY?.trim();
  return [...listed, ...(key ? [new ethers.Wallet(key).address] : [])].filter((a) => a !== '');
}

function argValue(args: string[], flag: string): string | undefined {
  const index = args.indexOf(flag);
  return index >= 0 ? args[index + 1] : undefined;
}

async function main() {
  const args = process.argv.slice(2);
  const flags = new Set(['--rpc', '--contract', '--root', '--json', '--from-block', '--executors']);
  const files = args.filter((arg, i) => !arg.startsWith('--') && !flags.has(args[i - 1] ?? ''));
  if (files.length === 0) {
    throw new Error(
      'Usage: tsx scripts/experiments/independent-verify.ts <final.pdf> [...] [--rpc url] [--contract address] [--root root-ca.crt] [--json out.json]',
    );
  }
  const rpc = argValue(args, '--rpc') ?? process.env.BLOCKCHAIN_RPC_URL;
  const contract = argValue(args, '--contract') ?? process.env.CONTRACT_ADDRESS;
  if (!rpc || !contract) throw new Error('An RPC URL and the registry address are required.');
  const fromBlock = Number(
    argValue(args, '--from-block') ?? process.env.BLOCKCHAIN_DEPLOYMENT_BLOCK ?? 0,
  );
  const rootPath = argValue(args, '--root') ?? join(process.env.PKI_DIR ?? 'pki', 'root-ca.crt');
  const rootDer = Buffer.from(new X509Certificate(readFileSync(rootPath)).raw);

  const executors = (argValue(args, '--executors') ?? publishedExecutorsFromEnv().join(','))
    .split(',')
    .map((address) => address.trim())
    .filter((address) => address !== '');
  const reader = new RegistryReader(rpc, contract, fromBlock);
  const reports: IndependentReport[] = [];
  for (const file of files) {
    const report = await verifyIndependently(file, reader, [rootDer], executors);
    reports.push(report);
    const anchor = report.anchors[0];
    console.log(
      [
        `${report.file}: ${report.verified ? 'VERIFIED' : 'NOT VERIFIED'}`,
        `  title=${report.documentTitle ?? '-'}  source=${report.sourceAttachment ?? 'none'}`,
        `  Hs=${report.sourceHash ?? '-'}`,
        `  Hf=${report.finalHash}`,
        `  R =${report.merkleRoot ?? '-'}`,
        anchor
          ? report.anchors
              .map(
                (a) =>
                  `  anchor: batch #${a.batchId}, block ${a.blockNumber ?? '?'}, ${a.blockTime}, executor ${a.executor}${a.executorTrusted === false ? ' (NOT a published service wallet)' : ''}, tx ${a.txHash ?? '?'}`,
              )
              .join('\n')
          : '  anchor: none found on-chain for R',
        `  signatures: ${report.signatureCount}, valid=${report.signaturesValid}, last TSA time=${report.lastTimestamp ?? '-'}`,
      ].join('\n'),
    );
  }
  const jsonPath = argValue(args, '--json');
  if (jsonPath) writeFileSync(jsonPath, JSON.stringify(reports, null, 2));
}

if (process.argv[1] && import.meta.url.endsWith(basename(process.argv[1]))) {
  main().catch((error: unknown) => {
    console.error(error instanceof Error ? error.message : error);
    process.exit(1);
  });
}
