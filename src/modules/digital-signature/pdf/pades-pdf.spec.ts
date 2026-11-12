import * as asn1js from 'asn1js';
import { PDFDocument } from 'pdf-lib';
import * as pkijs from 'pkijs';
import {
  buildCadesDetachedSignature,
  ensurePkijsEngine,
  toArrayBuffer,
} from '../cms/cades-signed-data.builder.js';
import { createRootCa, issueCertificate, pemToDer, rsaSignSha256Hash } from '../pki/ca-demo.js';
import { addEmptySignatureFields, embedCmsSignature, preparePdfSignature } from './pades-pdf.js';

const root = createRootCa({ commonName: 'Test Root (CA nội bộ)', country: 'VN' });
const signers = ['Nguyễn Văn An', 'Trần Thị Bình'].map((name) => ({
  name,
  ...issueCertificate(root, { commonName: name }, { profile: 'DOCUMENT_SIGNING', validDays: 30 }),
}));

async function basePdf(): Promise<Buffer> {
  const pdf = await PDFDocument.create();
  pdf.addPage([595.28, 841.89]);
  pdf.addPage([595.28, 841.89]);
  addEmptySignatureFields(pdf, [
    { fieldName: 'Signature_a', pageIndex: 1, rect: [54, 520, 384, 204] },
    { fieldName: 'Signature_b', pageIndex: 1, rect: [54, 200, 384, 204] },
  ]);
  return Buffer.from(await pdf.save({ useObjectStreams: false }));
}

async function signTwice(): Promise<Buffer> {
  let pdf = await basePdf();
  for (const [index, signer] of signers.entries()) {
    const prepared = await preparePdfSignature({
      pdf,
      fieldName: index === 0 ? 'Signature_a' : 'Signature_b',
      signingTime: new Date(),
      signerName: signer.name,
      appearance: { lines: [`Ký số bởi: ${signer.name}`] },
      contentsBytes: 8_192,
    });
    const { cms } = await buildCadesDetachedSignature({
      contentDigest: prepared.digest,
      certificateChain: [pemToDer(signer.certificatePem), pemToDer(root.certificatePem)],
      signHash: async (hash) => rsaSignSha256Hash(signer.privateKeyPem, hash),
    });
    pdf = embedCmsSignature(prepared, cms);
  }
  return pdf;
}

async function inspect(pdf: Buffer) {
  ensurePkijsEngine();
  const text = pdf.toString('latin1');
  const matches = [...text.matchAll(/\/ByteRange\s*\[\s*(\d+)\s+(\d+)\s+(\d+)\s+(\d+)\s*\]/g)];
  return Promise.all(
    matches.map(async (match) => {
      const [s1, l1, s2, l2] = match.slice(1, 5).map(Number);
      const cms = Buffer.from(text.slice(l1 + 1, s2 - 1), 'hex');
      const contentInfo = new pkijs.ContentInfo({
        schema: asn1js.fromBER(toArrayBuffer(cms)).result,
      });
      const signedData = new pkijs.SignedData({ schema: contentInfo.content });
      const valid = await signedData
        .verify({
          signer: 0,
          data: toArrayBuffer(
            Buffer.concat([pdf.subarray(s1, s1 + l1), pdf.subarray(s2, s2 + l2)]),
          ),
          checkChain: true,
          trustedCerts: [pkijs.Certificate.fromBER(toArrayBuffer(pemToDer(root.certificatePem)))],
        })
        .catch(() => false);
      return { valid, coversWholeFile: s2 + l2 === pdf.length };
    }),
  );
}

describe('PAdES PDF signing', () => {
  it('keeps both sequential signatures valid; only the last covers the whole file', async () => {
    const pdf = await signTwice();
    expect(await inspect(pdf)).toEqual([
      { valid: true, coversWholeFile: false },
      { valid: true, coversWholeFile: true },
    ]);
    // The signed file is still a well-formed PDF with both fields filled.
    const reloaded = await PDFDocument.load(pdf, { updateMetadata: false });
    expect(reloaded.getPageCount()).toBe(2);
  }, 60_000);

  it('detects edits inside the signed bytes and data appended after the last signature', async () => {
    const pdf = await signTwice();
    const tampered = Buffer.from(pdf);
    const offset = tampered.indexOf('595.28', 0, 'latin1');
    tampered.write('595.29', offset, 'latin1');
    expect((await inspect(tampered)).map((s) => s.valid)).toEqual([false, false]);

    const appended = Buffer.concat([pdf, Buffer.from('\n% appended\n', 'latin1')]);
    expect(await inspect(appended)).toEqual([
      { valid: true, coversWholeFile: false },
      { valid: true, coversWholeFile: false },
    ]);
  }, 60_000);

  it('refuses to sign the same field twice', async () => {
    const pdf = await signTwice();
    await expect(
      preparePdfSignature({
        pdf,
        fieldName: 'Signature_a',
        signingTime: new Date(),
        signerName: 'x',
        appearance: { lines: [] },
      }),
    ).rejects.toThrow('already signed');
  }, 60_000);
});
