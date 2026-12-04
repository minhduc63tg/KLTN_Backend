/**
 * Builds the modified copies (attack variants) of every dataset document.
 *
 *   npx tsx scripts/experiments/make-variants.ts <dataDir>
 *
 * Reads <dataDir>/manifest.json and <dataDir>/files/<code>/ (final.pdf, source.pdf, rev-k.pdf)
 * and writes <dataDir>/variants/<code>/*.pdf plus <dataDir>/cases.json.
 *
 * Final PDF (Df), checked against the final-artifact record:
 *   T0 original                       T1 one byte changed inside the signed ByteRange
 *   T2 incremental update appended after the last signature (a box drawn over page 1)
 *   T3 rollback to revision D(k-1)    T5 Df of another contract
 *   T4 content changed, then every field re-signed with certificates issued by the same internal
 *      CA (compromised server) and time-stamped by the public TSA
 * Source file (Ds), checked against the contract-version record:
 *   T0 original   T1 one clause reworded   T5 Ds of another contract   T6 re-saved by pdf-lib
 */
import 'dotenv/config';
import { existsSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { join, resolve } from 'node:path';
import { PDFDocument, PDFName, PDFArray, PDFRef, rgb } from 'pdf-lib';
import {
  buildCadesDetachedSignature,
} from '../../src/modules/digital-signature/cms/cades-signed-data.builder.js';
import {
  embedCmsSignature,
  preparePdfSignature,
} from '../../src/modules/digital-signature/pdf/pades-pdf.js';
import { FontStack } from '../../src/modules/digital-signature/pdf/pdf-font-stack.js';
import {
  decryptPrivateKeyPem,
  issueCertificate,
  pemToDer,
  rsaSignSha256Hash,
  type PemKeyPair,
} from '../../src/modules/digital-signature/pki/ca-demo.js';
import {
  createTimeStampRequest,
  parseTimeStampResponse,
  timestampImprint,
} from '../../src/modules/digital-signature/tsa/rfc3161.js';
import { verifyPdfSignatures } from '../../src/modules/digital-signature/verify/pdf-signature-verifier.js';
import type { DatasetEntry } from './build-dataset.js';

export type VariantTarget = 'final' | 'source';
export type VariantType = 'T0' | 'T1' | 'T2' | 'T3' | 'T4' | 'T5' | 'T6';

export interface VerificationCase {
  caseId: string;
  code: string;
  size: DatasetEntry['size'];
  signers: number;
  target: VariantTarget;
  type: VariantType;
  file: string;
  /** final-artifact id or contract-version id the file is checked against. */
  recordId: string;
  bytes: number;
}

export const VARIANT_LABELS: Record<VariantType, string> = {
  T0: 'Bản gốc',
  T1: 'Sửa 1 byte / 1 điều khoản',
  T2: 'Cập nhật gia tăng sau chữ ký cuối',
  T3: 'Lùi về bản sửa đổi D(k-1)',
  T4: 'Sửa nội dung rồi ký lại bằng CA nội bộ',
  T5: 'Tráo tệp của hợp đồng khác',
  T6: 'Lưu lại bằng pdf-lib (giữ nguyên hiển thị)',
};

// ------------------------------------------------------------------ Df variants

/** T1: a single byte group inside the signed range (first MediaBox coordinate). */
export function flipSignedByte(pdf: Buffer): Buffer {
  const out = Buffer.from(pdf);
  const match = /\/MediaBox\s*\[\s*0\s+0\s+(\d+(?:\.\d+)?)/.exec(out.toString('latin1'));
  if (!match) throw new Error('MediaBox not found.');
  const offset = match.index + match[0].length - 1; // last digit of the width
  const digit = out[offset];
  out[offset] = digit === 0x39 ? 0x38 : digit + 1;
  return out;
}

/**
 * T2: a valid incremental update after the last signature: page 1 gets an extra content stream
 * that paints a box over the first clauses, as an editor saving "in place" would do.
 */
export async function appendIncrementalUpdate(pdf: Buffer): Promise<Buffer> {
  const doc = await PDFDocument.load(pdf, { updateMetadata: false });
  const page = doc.getPage(0);
  const pageRef = page.ref;
  const text = pdf.toString('latin1');
  const prev = Number(/startxref\s+(\d+)\s+%%EOF\s*$/.exec(text)?.[1]);
  if (!Number.isFinite(prev)) throw new Error('startxref not found.');
  const size = doc.context.largestObjectNumber + 1;
  const trailer = doc.context.trailerInfo;

  const contentNumber = size;
  const content = Buffer.from('q 1 1 1 rg 50 690 500 60 re f 0.8 0 0 rg 56 700 300 12 re f Q\n', 'latin1');
  const pageDict = page.node.clone(doc.context);
  const contents = page.node.get(PDFName.of('Contents'));
  const array = PDFArray.withContext(doc.context);
  if (contents instanceof PDFArray) for (let i = 0; i < contents.size(); i += 1) array.push(contents.get(i));
  else if (contents) array.push(contents);
  array.push(PDFRef.of(contentNumber));
  pageDict.set(PDFName.of('Contents'), array);

  const objects: Array<[number, Buffer]> = [
    [
      contentNumber,
      Buffer.concat([
        Buffer.from(`${contentNumber} 0 obj\n<< /Length ${content.length} >>\nstream\n`, 'latin1'),
        content,
        Buffer.from('\nendstream\nendobj\n', 'latin1'),
      ]),
    ],
    [pageRef.objectNumber, Buffer.from(`${pageRef.objectNumber} 0 obj\n${pageDict.toString()}\nendobj\n`, 'latin1')],
  ];
  let offset = pdf.length + 1;
  const chunks: Buffer[] = [Buffer.from('\n', 'latin1')];
  const entries: Array<[number, number]> = [];
  for (const [number, bytes] of objects) {
    entries.push([number, offset]);
    chunks.push(bytes);
    offset += bytes.length;
  }
  const xrefOffset = offset;
  let xref = 'xref\n';
  for (const [number, at] of entries.sort((a, b) => a[0] - b[0])) {
    xref += `${number} 1\n${String(at).padStart(10, '0')} 00000 n \n`;
  }
  xref +=
    `trailer\n<< /Size ${size + 1} /Root ${trailer.Root?.toString()}` +
    (trailer.Info ? ` /Info ${trailer.Info.toString()}` : '') +
    ` /Prev ${prev} >>\nstartxref\n${xrefOffset}\n%%EOF\n`;
  chunks.push(Buffer.from(xref, 'latin1'));
  return Buffer.concat([pdf, ...chunks]);
}

async function publicTimestamp(signatureValue: Buffer): Promise<Buffer> {
  const request = createTimeStampRequest(timestampImprint(signatureValue));
  const url = process.env.TSA_URL && process.env.TSA_URL !== 'none' ? process.env.TSA_URL : 'http://timestamp.digicert.com';
  for (let attempt = 0; attempt < 3; attempt += 1) {
    try {
      const response = await fetch(url, {
        method: 'POST',
        headers: { 'Content-Type': 'application/timestamp-query' },
        body: new Uint8Array(request.der),
        signal: AbortSignal.timeout(15_000),
      });
      return parseTimeStampResponse(Buffer.from(await response.arrayBuffer()), request).token;
    } catch (error) {
      if (attempt === 2) throw error;
    }
  }
  throw new Error('unreachable');
}

export function loadInternalRoot(): PemKeyPair {
  const pkiDir = resolve(process.env.PKI_DIR ?? 'pki');
  const passphrase = process.env.CA_DEMO_KEY_PASSPHRASE;
  if (!passphrase) throw new Error('CA_DEMO_KEY_PASSPHRASE is required to simulate a compromised server.');
  return {
    certificatePem: readFileSync(join(pkiDir, 'root-ca.crt'), 'utf8'),
    privateKeyPem: decryptPrivateKeyPem(readFileSync(join(pkiDir, 'root-ca.key.enc.pem'), 'utf8'), passphrase),
  };
}

/**
 * T4: what an attacker holding the server (and so the internal CA) can produce: D(0) with
 * changed content, re-signed field by field under the original signer names. The embedded
 * source file is left untouched. Every signature is valid and chains to the internal root.
 */
export async function forgeResigned(
  originalFinal: Buffer,
  revisionZero: Buffer,
  root: PemKeyPair,
): Promise<Buffer> {
  const original = await verifyPdfSignatures(originalFinal, [pemToDer(root.certificatePem)]);
  const doc = await PDFDocument.load(revisionZero, { updateMetadata: false });
  const fonts = await FontStack.embed(doc, 700);
  const page = doc.getPage(0);
  page.drawRectangle({ x: 50, y: 690, width: 500, height: 60, color: rgb(1, 1, 1) });
  fonts.draw(page, 'Điều 1. Bên B thanh toán 10% giá trị hợp đồng khi ký (điều khoản đã bị sửa).', {
    x: 56,
    y: 720,
    size: 10,
    color: rgb(0, 0, 0),
  });
  let pdf: Buffer = Buffer.from(await doc.save({ useObjectStreams: false }));
  for (const signature of original.signatures) {
    const name = signature.signerName ?? 'Người ký';
    const issued = issueCertificate(
      root,
      { commonName: name, organization: 'KLTN Electronic Contract Demo', country: 'VN' },
      { profile: 'DOCUMENT_SIGNING', validDays: 365 },
    );
    const prepared = await preparePdfSignature({
      pdf,
      fieldName: signature.fieldName ?? "",
      signingTime: new Date(),
      signerName: name,
      reason: 'Ký hợp đồng',
      location: 'Việt Nam',
      appearance: { lines: [`Ký số bởi: ${name}`, `Thời điểm: ${new Date().toISOString()}`] },
    });
    const { cms } = await buildCadesDetachedSignature({
      contentDigest: prepared.digest,
      certificateChain: [pemToDer(issued.certificatePem), pemToDer(root.certificatePem)],
      signHash: async (hash) => rsaSignSha256Hash(issued.privateKeyPem, hash),
      timestamp: publicTimestamp,
    });
    pdf = Buffer.from(embedCmsSignature(prepared, cms));
  }
  return pdf;
}

// ------------------------------------------------------------------ Ds variants

/** T1 on Ds: the first clause is painted over and reworded (full pdf-lib save). */
export async function rewordClause(source: Buffer): Promise<Buffer> {
  const doc = await PDFDocument.load(source, { updateMetadata: false });
  const fonts = await FontStack.embed(doc, 400);
  const page = doc.getPage(0);
  page.drawRectangle({ x: 50, y: 715, width: 500, height: 34, color: rgb(1, 1, 1) });
  fonts.draw(page, 'Điều 1. Bên B thanh toán 10% giá trị hợp đồng khi ký.', { x: 56, y: 740, size: 10 });
  return Buffer.from(await doc.save({ useObjectStreams: false }));
}

/** T6: load and save again, nothing changed on screen. */
export async function resave(source: Buffer): Promise<Buffer> {
  const doc = await PDFDocument.load(source, { updateMetadata: false });
  return Buffer.from(await doc.save());
}

// ------------------------------------------------------------------ main

async function main() {
  const dataDir = process.argv[2] ?? 'D:/KLTN_25/experiment-data';
  const manifest = JSON.parse(readFileSync(join(dataDir, 'manifest.json'), 'utf8')) as DatasetEntry[];
  const done = manifest.filter((entry) => entry.done);
  if (done.length < 2) throw new Error('At least two finished contracts are needed (T5 swaps files).');
  const root = loadInternalRoot();
  const cases: VerificationCase[] = [];

  for (const [index, entry] of done.entries()) {
    const files = join(dataDir, 'files', entry.code);
    const out = join(dataDir, 'variants', entry.code);
    mkdirSync(out, { recursive: true });
    const other = done[(index + 1) % done.length];
    const record = JSON.parse(readFileSync(join(files, 'record.json'), 'utf8')) as {
      source: { file: string };
      revisions: Array<{ revision: number; file: string }>;
    };
    const otherRecord = JSON.parse(
      readFileSync(join(dataDir, 'files', other.code, 'record.json'), 'utf8'),
    ) as { source: { file: string } };
    const final = readFileSync(join(files, 'final.pdf'));
    const source = readFileSync(join(files, record.source.file));
    const lastRevision = Math.max(...record.revisions.map((revision) => revision.revision));

    const write = async (
      target: VariantTarget,
      type: VariantType,
      make: () => Promise<Buffer> | Buffer,
    ) => {
      const file = join(out, `${target === 'final' ? 'Df' : 'Ds'}-${type}.pdf`);
      if (!existsSync(file)) writeFileSync(file, await make());
      cases.push({
        caseId: `${entry.code}/${target === 'final' ? 'Df' : 'Ds'}-${type}`,
        code: entry.code,
        size: entry.size,
        signers: entry.signers,
        target,
        type,
        file,
        recordId: target === 'final' ? entry.finalArtifactId! : entry.contractVersionId!,
        bytes: readFileSync(file).length,
      });
    };

    await write('final', 'T0', () => final);
    await write('final', 'T1', () => flipSignedByte(final));
    await write('final', 'T2', () => appendIncrementalUpdate(final));
    await write('final', 'T3', () => readFileSync(join(files, `rev-${lastRevision - 1}.pdf`)));
    await write('final', 'T4', () => forgeResigned(final, readFileSync(join(files, 'rev-0.pdf')), root));
    await write('final', 'T5', () => readFileSync(join(dataDir, 'files', other.code, 'final.pdf')));
    await write('source', 'T0', () => source);
    await write('source', 'T1', () => rewordClause(source));
    await write('source', 'T5', () => readFileSync(join(dataDir, 'files', other.code, otherRecord.source.file)));
    await write('source', 'T6', () => resave(source));
    console.log(`${entry.code}: ${cases.filter((c) => c.code === entry.code).length} cases`);
  }
  writeFileSync(join(dataDir, 'cases.json'), JSON.stringify(cases, null, 2));
  console.log(`${cases.length} cases written to ${join(dataDir, 'cases.json')}`);
}

if (process.argv[1]?.endsWith('make-variants.ts')) {
  main().catch((error: unknown) => {
    console.error(error);
    process.exit(1);
  });
}
