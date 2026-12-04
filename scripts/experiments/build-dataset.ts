/**
 * Builds the experiment dataset: independent PAdES contracts created, signed, finalized and
 * anchored through the real REST API of a locally running backend (Neon + Polygon Amoy).
 *
 *   npx tsx scripts/experiments/build-dataset.ts <dataDir> [--api http://localhost:3100/api/v1]
 *
 * Run the backend for the experiment with TSA_FALLBACK=none (every time-stamp from the public
 * TSA) and without RESEND_* (no e-mail to the experiment accounts). Experiment accounts are
 * created directly in the database (as prisma/seed-admin.ts does), because registration needs an
 * e-mailed OTP; everything else goes through the API. The script resumes: contracts already
 * marked done in <dataDir>/manifest.json are skipped.
 */
import 'dotenv/config';
import { randomBytes } from 'node:crypto';
import { existsSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { deflateSync } from 'node:zlib';
import { PrismaPg } from '@prisma/adapter-pg';
import { hash } from 'argon2';
import { PDFDocument, rgb } from 'pdf-lib';
import { PrismaClient } from '../../src/generated/prisma/client.js';
import { FontStack } from '../../src/modules/digital-signature/pdf/pdf-font-stack.js';
import { PASSWORD_HASH_OPTIONS } from '../../src/modules/auth/password.service.js';
import { fetchArtifacts } from './fetch-artifacts.js';

type SizeClass = 'S' | 'M' | 'L';

interface DatasetSpec {
  code: string;
  size: SizeClass;
  pages: number;
  signers: number;
}

/** 10 independent contracts: 3 size classes, 1-3 signers each. */
const SPECS: DatasetSpec[] = [
  { code: 'EXP-2026-001', size: 'S', pages: 1, signers: 1 },
  { code: 'EXP-2026-002', size: 'S', pages: 1, signers: 2 },
  { code: 'EXP-2026-003', size: 'S', pages: 1, signers: 3 },
  { code: 'EXP-2026-004', size: 'S', pages: 2, signers: 2 },
  { code: 'EXP-2026-005', size: 'M', pages: 10, signers: 1 },
  { code: 'EXP-2026-006', size: 'M', pages: 10, signers: 2 },
  { code: 'EXP-2026-007', size: 'M', pages: 10, signers: 3 },
  { code: 'EXP-2026-008', size: 'L', pages: 30, signers: 1 },
  { code: 'EXP-2026-009', size: 'L', pages: 30, signers: 2 },
  { code: 'EXP-2026-010', size: 'L', pages: 30, signers: 3 },
];

const ACCOUNT_EMAILS = {
  owner: 'exp.owner@example.com',
  signers: ['exp.signer1@example.com', 'exp.signer2@example.com', 'exp.signer3@example.com'],
};

interface Accounts {
  password: string;
}

export interface DatasetEntry extends DatasetSpec {
  done: boolean;
  contractId?: string;
  contractVersionId?: string;
  finalArtifactId?: string;
  anchorBatchId?: string;
  sourceBytes?: number;
  timings?: {
    uploadMs: number | null;
    signMs: number[];
    finalizeMs: number;
    anchorSubmitMs: number;
    anchorConfirmMs: number;
  };
  anchor?: { txHash: string | null; blockNumber: string | null; gasUsed: string | null; merkleRoot: string };
}

// ---------------------------------------------------------------- deterministic test content

function prng(seed: number) {
  let state = seed >>> 0;
  return () => {
    state = (state + 0x6d2b79f5) >>> 0;
    let t = state;
    t = Math.imul(t ^ (t >>> 15), t | 1);
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

const CRC_TABLE = Array.from({ length: 256 }, (_, n) => {
  let c = n;
  for (let k = 0; k < 8; k += 1) c = c & 1 ? 0xedb88320 ^ (c >>> 1) : c >>> 1;
  return c >>> 0;
});

function crc32(bytes: Buffer): number {
  let crc = 0xffffffff;
  for (const byte of bytes) crc = CRC_TABLE[(crc ^ byte) & 0xff] ^ (crc >>> 8);
  return (crc ^ 0xffffffff) >>> 0;
}

function pngChunk(type: string, data: Buffer): Buffer {
  const length = Buffer.alloc(4);
  length.writeUInt32BE(data.length);
  const body = Buffer.concat([Buffer.from(type, 'latin1'), data]);
  const crc = Buffer.alloc(4);
  crc.writeUInt32BE(crc32(body));
  return Buffer.concat([length, body, crc]);
}

/** 8-bit grayscale PNG from a pixel function. */
function grayPng(width: number, height: number, pixel: (x: number, y: number) => number): Buffer {
  const raw = Buffer.alloc((width + 1) * height);
  for (let y = 0; y < height; y += 1) {
    raw[y * (width + 1)] = 0;
    for (let x = 0; x < width; x += 1) raw[y * (width + 1) + 1 + x] = pixel(x, y);
  }
  const header = Buffer.alloc(13);
  header.writeUInt32BE(width, 0);
  header.writeUInt32BE(height, 4);
  header[8] = 8;
  header[9] = 0;
  return Buffer.concat([
    Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]),
    pngChunk('IHDR', header),
    pngChunk('IDAT', deflateSync(raw, { level: 9 })),
    pngChunk('IEND', Buffer.alloc(0)),
  ]);
}

/** A light "scanned page" texture; the noise keeps it from compressing to nothing. */
function scanTexture(seed: number): Buffer {
  const random = prng(seed);
  return grayPng(300, 400, (x, y) => {
    const base = 238 + Math.round(6 * Math.sin((x + y) / 50));
    return base + Math.floor(random() * 3) - 1;
  });
}

function signatureImage(seed: number): Buffer {
  const random = prng(seed);
  const a = 18 + random() * 12;
  const f = 0.03 + random() * 0.03;
  return grayPng(360, 120, (x, y) => {
    const curve = 60 + a * Math.sin(x * f) * Math.cos(x * f * 0.37);
    return Math.abs(y - curve) < 2.2 && x > 20 && x < 340 ? 20 : 255;
  });
}

const CLAUSES = [
  'Bên A đồng ý cung cấp dịch vụ triển khai và bảo trì hệ thống theo phạm vi mô tả tại phụ lục kỹ thuật.',
  'Bên B có trách nhiệm thanh toán đầy đủ, đúng hạn theo tiến độ nghiệm thu từng giai đoạn của dự án.',
  'Mọi thay đổi về phạm vi công việc phải được hai bên lập thành phụ lục và ký xác nhận trước khi thực hiện.',
  'Các bên cam kết bảo mật thông tin nhận được trong quá trình thực hiện hợp đồng trong thời hạn năm năm.',
  'Tranh chấp phát sinh được ưu tiên giải quyết bằng thương lượng; nếu không thành sẽ đưa ra tòa án có thẩm quyền.',
  'Hợp đồng có hiệu lực kể từ ngày ký và được lập thành văn bản điện tử có giá trị pháp lý như bản giấy.',
];

async function buildSourcePdf(spec: DatasetSpec, seed: number): Promise<Buffer> {
  const pdf = await PDFDocument.create({ updateMetadata: false });
  pdf.setTitle(`Hợp đồng thực nghiệm ${spec.code}`);
  pdf.setCreationDate(new Date('2026-12-01T00:00:00Z'));
  pdf.setModificationDate(new Date('2026-12-01T00:00:00Z'));
  const regular = await FontStack.embed(pdf, 400);
  const bold = await FontStack.embed(pdf, 700);
  const random = prng(seed);
  for (let index = 0; index < spec.pages; index += 1) {
    const page = pdf.addPage([595.28, 841.89]);
    if (spec.size !== 'S') {
      const image = await pdf.embedPng(scanTexture(seed * 100 + index));
      page.drawImage(image, { x: 0, y: 0, width: 595.28, height: 841.89, opacity: 0.6 });
    }
    bold.draw(page, `HỢP ĐỒNG THỰC NGHIỆM ${spec.code}`, { x: 56, y: 780, size: 15 });
    regular.draw(page, `Trang ${index + 1}/${spec.pages}`, {
      x: 480,
      y: 40,
      size: 9,
      color: rgb(0.4, 0.4, 0.4),
    });
    let y = 740;
    for (let clauseNumber = 1; y > 100; clauseNumber += 1) {
      const clause = CLAUSES[Math.floor(random() * CLAUSES.length)];
      const words = `Điều ${index * 20 + clauseNumber}. ${clause}`.split(' ');
      let line = '';
      for (const word of words) {
        const candidate = line ? `${line} ${word}` : word;
        if (regular.widthOfTextAtSize(candidate, 10) > 483 && line) {
          regular.draw(page, line, { x: 56, y, size: 10 });
          y -= 15;
          line = word;
        } else line = candidate;
      }
      regular.draw(page, line, { x: 56, y, size: 10 });
      y -= 24;
    }
  }
  return Buffer.from(await pdf.save({ useObjectStreams: false }));
}

// ---------------------------------------------------------------- API client

class Api {
  constructor(private readonly base: string) {}

  async request<T>(
    method: string,
    path: string,
    token: string | null,
    body?: unknown,
  ): Promise<T> {
    const headers: Record<string, string> = { 'user-agent': 'contracthub-experiment/1.0' };
    if (token) headers.authorization = `Bearer ${token}`;
    let payload: BodyInit | undefined;
    if (body instanceof FormData) payload = body;
    else if (body !== undefined) {
      headers['content-type'] = 'application/json';
      payload = JSON.stringify(body);
    }
    const response = await fetch(`${this.base}${path}`, { method, headers, body: payload });
    const text = await response.text();
    if (!response.ok) throw new Error(`${method} ${path} -> HTTP ${response.status}: ${text.slice(0, 400)}`);
    return (text ? JSON.parse(text) : undefined) as T;
  }

  /** Binary response (documents); returns the body bytes. */
  async raw(method: string, path: string, token: string): Promise<Buffer> {
    const response = await fetch(`${this.base}${path}`, {
      method,
      headers: { authorization: `Bearer ${token}`, 'user-agent': 'contracthub-experiment/1.0' },
    });
    if (!response.ok) {
      throw new Error(`${method} ${path} -> HTTP ${response.status}: ${(await response.text()).slice(0, 400)}`);
    }
    return Buffer.from(await response.arrayBuffer());
  }

  async login(email: string, password: string): Promise<string> {
    const result = await this.request<{ accessToken: string }>('POST', '/auth/login', null, {
      email,
      password,
    });
    return result.accessToken;
  }
}

const sleep = (ms: number) => new Promise((resolve) => setTimeout(resolve, ms));

async function ensureAccounts(prisma: PrismaClient, dataDir: string): Promise<Accounts> {
  const file = join(dataDir, 'accounts.json');
  const accounts: Accounts = existsSync(file)
    ? (JSON.parse(readFileSync(file, 'utf8')) as Accounts)
    : { password: randomBytes(18).toString('base64url') };
  writeFileSync(file, JSON.stringify(accounts, null, 2));
  const passwordHash = await hash(accounts.password, PASSWORD_HASH_OPTIONS);
  const people = [
    { email: ACCOUNT_EMAILS.owner, fullName: 'Chủ hợp đồng thực nghiệm' },
    ...ACCOUNT_EMAILS.signers.map((email, i) => ({
      email,
      fullName: `Người ký thực nghiệm ${i + 1}`,
    })),
  ];
  for (const person of people) {
    await prisma.user.upsert({
      where: { email: person.email },
      update: { passwordHash, emailVerifiedAt: new Date() },
      create: { ...person, passwordHash, emailVerifiedAt: new Date() },
    });
  }
  return accounts;
}

async function buildOne(
  api: Api,
  prisma: PrismaClient,
  spec: DatasetSpec,
  tokens: { owner: string; signers: string[] },
  dataDir: string,
  seed: number,
): Promise<DatasetEntry> {
  const dir = join(dataDir, 'files', spec.code);
  mkdirSync(dir, { recursive: true });
  const source = await buildSourcePdf(spec, seed);
  writeFileSync(join(dir, 'upload.pdf'), source);

  // Resume a contract left half-way by an interrupted run (signing already started).
  const existing = await prisma.contract.findUnique({
    where: { code: spec.code },
    select: {
      id: true,
      signingVersionId: true,
      signers: { where: { appendixId: null }, orderBy: { createdAt: 'asc' }, select: { id: true, email: true, status: true } },
    },
  });
  let contract: { id: string };
  let version: { id: string };
  let uploadMs: number | null = null;
  let signers: Array<{ id: string; index: number; signed: boolean }>;
  let started: number;
  if (existing?.signingVersionId) {
    contract = { id: existing.id };
    version = { id: existing.signingVersionId };
    signers = existing.signers.map((signer) => ({
      id: signer.id,
      index: ACCOUNT_EMAILS.signers.indexOf(signer.email),
      signed: signer.status === 'SIGNED',
    }));
  } else {
    if (existing) throw new Error(`${spec.code} exists as an unfinished draft; remove it first.`);
    contract = await api.request<{ id: string }>('POST', '/contracts', tokens.owner, {
      code: spec.code,
      title: `Hợp đồng thực nghiệm ${spec.code} (${spec.pages} trang, ${spec.signers} bên ký)`,
    });
    const form = new FormData();
    form.append('file', new Blob([new Uint8Array(source)], { type: 'application/pdf' }), `${spec.code}.pdf`);
    form.append('changeNote', 'Experiment dataset');
    started = performance.now();
    version = await api.request<{ id: string }>(
      'POST',
      `/contracts/${contract.id}/versions`,
      tokens.owner,
      form,
    );
    uploadMs = performance.now() - started;
    signers = [];
    for (let i = 0; i < spec.signers; i += 1) {
      const created = await api.request<{ signer: { id: string } }>(
        'POST',
        `/contracts/${contract.id}/signers`,
        tokens.owner,
        {
          fullName: `Người ký thực nghiệm ${i + 1}`,
          email: ACCOUNT_EMAILS.signers[i],
          signerRole: `Bên ${String.fromCharCode(65 + i)}`,
        },
      );
      signers.push({ id: created.signer.id, index: i, signed: false });
    }
    await api.request('POST', `/contracts/${contract.id}/signing/start`, tokens.owner, {
      versionId: version.id,
    });
  }

  const signMs: number[] = [];
  for (const { id: signerId, index: i, signed } of signers) {
    if (signed) continue;
    // A signer must open the frozen document before the API accepts the signature.
    await api.raw('GET', `/signers/${signerId}/document`, tokens.signers[i]);
    const signature = new FormData();
    signature.append(
      'signature',
      new Blob([new Uint8Array(signatureImage(seed * 10 + i))], { type: 'image/png' }),
      'signature.png',
    );
    signature.append('consent', 'true');
    started = performance.now();
    await api.request('POST', `/signers/${signerId}/sign`, tokens.signers[i], signature);
    signMs.push(performance.now() - started);
  }

  started = performance.now();
  let artifact: { id: string; fileHash: string } | null = null;
  for (let attempt = 0; attempt < 30 && !artifact; attempt += 1) {
    try {
      artifact = await api.request<{ id: string; fileHash: string }>(
        'POST',
        `/contracts/${contract.id}/final-artifact`,
        tokens.owner,
      );
    } catch (error) {
      if (attempt === 29) throw error;
      await sleep(4_000);
    }
  }
  const finalizeMs = performance.now() - started;

  started = performance.now();
  const submitted = await api.request<{ id: string }>('POST', '/blockchain/anchor', tokens.owner, {
    contractId: contract.id,
  });
  const anchorSubmitMs = performance.now() - started;
  let batch: {
    status: string;
    txHash: string | null;
    blockNumber: string | null;
    gasUsed: string | null;
    merkleRoot: string;
  } | null = null;
  for (let attempt = 0; attempt < 180; attempt += 1) {
    batch = await api.request('GET', `/blockchain/anchors/${submitted.id}`, tokens.owner);
    if (batch?.status === 'CONFIRMED' || batch?.status === 'FAILED') break;
    await sleep(5_000);
  }
  if (batch?.status !== 'CONFIRMED') {
    throw new Error(`${spec.code}: anchor ${submitted.id} ended as ${batch?.status ?? 'unknown'}.`);
  }
  const anchorConfirmMs = performance.now() - started;

  return {
    ...spec,
    done: true,
    contractId: contract.id,
    contractVersionId: version.id,
    finalArtifactId: artifact!.id,
    anchorBatchId: submitted.id,
    sourceBytes: source.length,
    timings: { uploadMs, signMs, finalizeMs, anchorSubmitMs, anchorConfirmMs },
    anchor: {
      txHash: batch.txHash,
      blockNumber: batch.blockNumber,
      gasUsed: batch.gasUsed,
      merkleRoot: batch.merkleRoot,
    },
  };
}

async function main() {
  const args = process.argv.slice(2);
  const dataDir = args.find((arg) => !arg.startsWith('--')) ?? 'D:/KLTN_25/experiment-data';
  const apiIndex = args.indexOf('--api');
  const api = new Api(apiIndex >= 0 ? args[apiIndex + 1] : 'http://localhost:3100/api/v1');
  mkdirSync(dataDir, { recursive: true });
  if (args.includes('--preview')) {
    // Only renders the source files, to check their sizes; touches neither the API nor the DB.
    for (const [index, spec] of SPECS.entries()) {
      const bytes = await buildSourcePdf(spec, index + 1);
      writeFileSync(join(dataDir, `preview-${spec.code}.pdf`), bytes);
      console.log(`${spec.code} ${spec.size} ${spec.pages}p: ${bytes.length} B`);
    }
    return;
  }
  const manifestPath = join(dataDir, 'manifest.json');
  const manifest: DatasetEntry[] = existsSync(manifestPath)
    ? (JSON.parse(readFileSync(manifestPath, 'utf8')) as DatasetEntry[])
    : SPECS.map((spec) => ({ ...spec, done: false }));

  const connectionString = process.env.DIRECT_URL ?? process.env.DATABASE_URL;
  if (!connectionString) throw new Error('DIRECT_URL or DATABASE_URL must be set.');
  const prisma = new PrismaClient({ adapter: new PrismaPg({ connectionString }) });
  try {
    const accounts = await ensureAccounts(prisma, dataDir);
    const tokens = {
      owner: await api.login(ACCOUNT_EMAILS.owner, accounts.password),
      signers: [] as string[],
    };
    for (const email of ACCOUNT_EMAILS.signers) tokens.signers.push(await api.login(email, accounts.password));

    for (let index = 0; index < manifest.length; index += 1) {
      if (manifest[index].done) continue;
      const spec = manifest[index];
      console.log(`[${spec.code}] ${spec.pages} pages, ${spec.signers} signer(s)...`);
      manifest[index] = await buildOne(api, prisma, spec, tokens, dataDir, index + 1);
      writeFileSync(manifestPath, JSON.stringify(manifest, null, 2));
      await fetchArtifacts(prisma, join(dataDir, 'files'), spec.code);
      const entry = manifest[index];
      console.log(
        `  done: Ds ${entry.sourceBytes} B, sign ${entry.timings!.signMs.map((ms) => Math.round(ms)).join('/')} ms, anchor tx ${entry.anchor!.txHash} (${Math.round(entry.timings!.anchorConfirmMs / 1000)} s to confirm)`,
      );
    }

    // No e-mail must ever reach the placeholder experiment addresses.
    const contractIds = manifest.map((entry) => entry.contractId).filter((id): id is string => !!id);
    const cancelled = await prisma.notification.updateMany({
      where: { contractId: { in: contractIds }, status: 'PENDING' },
      data: { status: 'CANCELLED' },
    });
    console.log(`Cancelled ${cancelled.count} pending experiment notification(s).`);
  } finally {
    await prisma.$disconnect();
  }
}

main().catch((error: unknown) => {
  console.error(error instanceof Error ? error.message : error);
  process.exit(1);
});
