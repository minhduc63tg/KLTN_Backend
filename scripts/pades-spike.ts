/**
 * Step 0 spike: produce a PDF carrying two sequential PAdES-B-B signatures made with
 * certificates issued by the internal demo CA, then self-verify it.
 *
 *   npx tsx scripts/pades-spike.ts <output-dir>
 *
 * Writes root.crt, spike-signed.pdf, spike-tampered.pdf and spike-appended.pdf.
 */
import * as asn1js from 'asn1js';
import { mkdirSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { crc32, deflateSync } from 'node:zlib';
import { PDFDocument, rgb } from 'pdf-lib';
import * as pkijs from 'pkijs';
import {
  buildCadesDetachedSignature,
  ensurePkijsEngine,
  toArrayBuffer,
} from '../src/modules/digital-signature/cms/cades-signed-data.builder.js';
import {
  addEmptySignatureFields,
  digestByteRange,
  embedCmsSignature,
  preparePdfSignature,
} from '../src/modules/digital-signature/pdf/pades-pdf.js';
import { FontStack } from '../src/modules/digital-signature/pdf/pdf-font-stack.js';
import {
  createTimeStampRequest,
  issueTimeStampToken,
  parseTimeStampResponse,
  timestampImprint,
} from '../src/modules/digital-signature/tsa/rfc3161.js';
import { verifyPdfSignatures } from '../src/modules/digital-signature/verify/pdf-signature-verifier.js';
import {
  buildPkcs12,
  createRootCa,
  issueCertificate,
  openPkcs12,
  pemToDer,
  rsaSignSha256Hash,
} from '../src/modules/digital-signature/pki/ca-demo.js';

const outDir = process.argv[2];
if (!outDir) throw new Error('Usage: tsx scripts/pades-spike.ts <output-dir>');
mkdirSync(outDir, { recursive: true });

function signaturePng(seed: number): Buffer {
  const width = 320;
  const height = 120;
  const raw = Buffer.alloc((width * 4 + 1) * height);
  for (let x = 10; x < width - 10; x += 1) {
    const yc = height / 2 + Math.sin(x / (14 + seed * 3)) * 30 + Math.cos(x / 9) * 8;
    for (let dy = -2; dy <= 2; dy += 1) {
      const y = Math.round(yc + dy);
      if (y < 0 || y >= height) continue;
      const offset = y * (width * 4 + 1) + 1 + x * 4;
      raw.writeUInt32BE(seed === 1 ? 0x1a3a8cff : 0x8c1a3aff, offset);
    }
  }
  const chunk = (type: string, data: Buffer) => {
    const body = Buffer.concat([Buffer.from(type, 'latin1'), data]);
    const out = Buffer.alloc(body.length + 8);
    out.writeUInt32BE(data.length, 0);
    body.copy(out, 4);
    out.writeUInt32BE(crc32(body), body.length + 4);
    return out;
  };
  const header = Buffer.alloc(13);
  header.writeUInt32BE(width, 0);
  header.writeUInt32BE(height, 4);
  header.set([8, 6, 0, 0, 0], 8);
  return Buffer.concat([
    Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]),
    chunk('IHDR', header),
    chunk('IDAT', deflateSync(raw)),
    chunk('IEND', Buffer.alloc(0)),
  ]);
}

const signers = [
  { id: 'signer-a', name: 'Nguyễn Văn An', email: 'an.nguyen@example.test', role: 'Bên A' },
  { id: 'signer-b', name: 'Trần Thị Bình', email: 'binh.tran@example.test', role: 'Bên B' },
];

async function buildBasePdf(): Promise<Buffer> {
  const pdf = await PDFDocument.create();
  pdf.setTitle('PAdES spike');
  const fonts = await FontStack.embed(pdf, 400);
  const page = pdf.addPage([595.28, 841.89]);
  fonts.draw(page, 'HỢP ĐỒNG MẪU – kiểm thử chữ ký số PAdES', { x: 54, y: 780, size: 16 });
  fonts.draw(page, 'Chữ ký số dùng chứng thư do CA nội bộ cấp (CA demo).', {
    x: 54,
    y: 750,
    size: 11,
  });
  const fields = signers.map((signer, index) => {
    const signerPage = pdf.addPage([595.28, 841.89]);
    fonts.draw(signerPage, `NGƯỜI KÝ ${index + 1}: ${signer.name}`, { x: 54, y: 780, size: 14 });
    fonts.draw(signerPage, `Email: ${signer.email} · Vai trò: ${signer.role}`, {
      x: 54,
      y: 755,
      size: 10,
    });
    signerPage.drawRectangle({
      x: 54,
      y: 520,
      width: 384,
      height: 204,
      borderColor: rgb(0.75, 0.75, 0.75),
      borderWidth: 1,
    });
    return {
      fieldName: `Signature_${signer.id}`,
      pageIndex: index + 1,
      rect: [54, 520, 384, 204] as [number, number, number, number],
    };
  });
  addEmptySignatureFields(pdf, fields);
  return Buffer.from(await pdf.save({ useObjectStreams: false }));
}

function extractSignatures(pdf: Buffer) {
  const text = pdf.toString('latin1');
  const result: Array<{ byteRange: [number, number, number, number]; cms: Buffer }> = [];
  for (const match of text.matchAll(/\/ByteRange\s*\[\s*(\d+)\s+(\d+)\s+(\d+)\s+(\d+)\s*\]/g)) {
    const byteRange = match.slice(1, 5).map(Number) as [number, number, number, number];
    const hex = text.slice(byteRange[1] + 1, byteRange[2] - 1);
    result.push({ byteRange, cms: Buffer.from(hex, 'hex') });
  }
  return result;
}

async function verify(label: string, pdf: Buffer, rootDer: Buffer): Promise<void> {
  ensurePkijsEngine();
  console.log(`\n== ${label} (${pdf.length} bytes)`);
  const signatures = extractSignatures(pdf);
  for (const [index, signature] of signatures.entries()) {
    const [s1, l1, s2, l2] = signature.byteRange;
    const signedBytes = Buffer.concat([pdf.subarray(s1, s1 + l1), pdf.subarray(s2, s2 + l2)]);
    const parsed = asn1js.fromBER(toArrayBuffer(signature.cms));
    const contentInfo = new pkijs.ContentInfo({ schema: parsed.result });
    const signedData = new pkijs.SignedData({ schema: contentInfo.content });
    const result = await signedData
      .verify({
        signer: 0,
        data: toArrayBuffer(signedBytes),
        checkChain: true,
        trustedCerts: [pkijs.Certificate.fromBER(toArrayBuffer(rootDer))],
        extendedMode: true,
      })
      .catch((error: { message?: string }) => {
        console.log(`  #${index + 1}: INVALID — ${error.message}`);
        return null;
      });
    if (!result) continue;
    const coversWhole = s2 + l2 === pdf.length;
    const subject = signedData.certificates?.[0] as pkijs.Certificate;
    const cn = subject.subject.typesAndValues.find((tv) => tv.type === '2.5.4.3')?.value.valueBlock
      .value;
    console.log(
      `  #${index + 1} ${cn}: signatureVerified=${result.signatureVerified} ` +
        `chain=${result.signerCertificateVerified} coversWholeFile=${coversWhole} ` +
        `digestHex=${digestByteRange(pdf, signature.byteRange).toString('hex').slice(0, 16)}…`,
    );
  }
}

async function main(): Promise<void> {
  const root = createRootCa({
    commonName: 'KLTN Demo Root CA (CA nội bộ)',
    organization: 'KLTN Electronic Contract Demo',
    country: 'VN',
  });
  const rootDer = pemToDer(root.certificatePem);
  writeFileSync(join(outDir, 'root.crt'), root.certificatePem);
  const tsaPair = issueCertificate(
    root,
    { commonName: 'KLTN Demo Time-Stamping Authority (CA nội bộ)', country: 'VN' },
    { profile: 'TIME_STAMPING', validDays: 365 },
  );
  // PAdES-B-T: signer 1 uses the public DigiCert TSA, signer 2 the internal demo TSA.
  const timestamp = async (signatureValue: Buffer, index: number): Promise<Buffer> => {
    const request = createTimeStampRequest(timestampImprint(signatureValue));
    if (index === 0) {
      const response = await fetch('http://timestamp.digicert.com', {
        method: 'POST',
        headers: { 'Content-Type': 'application/timestamp-query' },
        body: new Uint8Array(request.der),
      });
      const result = parseTimeStampResponse(Buffer.from(await response.arrayBuffer()), request);
      console.log(`  DigiCert TSA genTime ${result.genTime.toISOString()}`);
      writeFileSync(join(outDir, 'signer-a.tst'), result.token);
      return result.token;
    }
    const result = await issueTimeStampToken(request, {
      certificateChain: [pemToDer(tsaPair.certificatePem), rootDer],
      signHash: async (hash) => rsaSignSha256Hash(tsaPair.privateKeyPem, hash),
    });
    console.log(`  demo TSA genTime ${result.genTime.toISOString()}`);
    writeFileSync(join(outDir, 'signer-b.tst'), result.token);
    return result.token;
  };

  let pdf = await buildBasePdf();
  writeFileSync(join(outDir, 'spike-base.pdf'), pdf);

  for (const [index, signer] of signers.entries()) {
    const issued = issueCertificate(
      root,
      {
        commonName: signer.name,
        email: signer.email,
        organization: 'KLTN Electronic Contract Demo',
        country: 'VN',
      },
      { profile: 'DOCUMENT_SIGNING', validDays: 365 },
    );
    const p12 = buildPkcs12(issued, [root.certificatePem], 'spike-password', signer.name);
    writeFileSync(join(outDir, `${signer.id}.p12`), p12);
    const keystore = openPkcs12(p12, 'spike-password');

    const signingTime = new Date();
    const prepared = await preparePdfSignature({
      pdf,
      fieldName: `Signature_${signer.id}`,
      signingTime,
      signerName: signer.name,
      reason: `Ký hợp đồng với vai trò ${signer.role}`,
      location: 'Việt Nam',
      appearance: {
        image: { bytes: signaturePng(index + 1), type: 'PNG' },
        lines: [
          `Ký số bởi: ${signer.name}`,
          `Thời điểm: ${signingTime.toISOString()}`,
          'Chữ ký số dùng chứng thư do CA nội bộ cấp',
        ],
      },
    });
    const { cms } = await buildCadesDetachedSignature({
      contentDigest: prepared.digest,
      certificateChain: keystore.certificateChain,
      signHash: async (hash) => rsaSignSha256Hash(keystore.privateKeyPem, hash),
      timestamp: (signatureValue) => timestamp(signatureValue, index),
    });
    pdf = embedCmsSignature(prepared, cms);
    console.log(`signed by ${signer.name}: CMS ${cms.length} bytes`);
  }
  writeFileSync(join(outDir, 'spike-signed.pdf'), pdf);
  await verify('signed', pdf, rootDer);
  const report = await verifyPdfSignatures(pdf, [rootDer]);
  for (const s of report.signatures) {
    console.log(
      `  verifier: ${s.signerName} integrity=${s.integrityValid} trusted=${s.chainTrusted} ` +
        `timestamp=${s.timestampTime?.toISOString()} timestampValid=${s.timestampValid}`,
    );
  }

  const tampered = Buffer.from(pdf);
  // Change the first page width (595.28 → 595.29) inside the signed byte range.
  const target = tampered.indexOf('595.28', 0, 'latin1');
  if (target < 0) throw new Error('Tamper target not found.');
  tampered.write('595.29', target, 'latin1');
  writeFileSync(join(outDir, 'spike-tampered.pdf'), tampered);
  await verify('tampered (1 byte group changed inside signed range)', tampered, rootDer);

  const appended = Buffer.concat([pdf, Buffer.from('\n% appended after signing\n', 'latin1')]);
  writeFileSync(join(outDir, 'spike-appended.pdf'), appended);
  await verify('appended after last signature', appended, rootDer);
}

main().catch((error) => {
  console.error(error);
  process.exit(1);
});
