import * as asn1js from 'asn1js';
import { createHash, X509Certificate } from 'node:crypto';
import { rootCertificates } from 'node:tls';
import {
  PDFArray,
  PDFDict,
  PDFDocument,
  PDFHexString,
  PDFName,
  PDFNumber,
  PDFRef,
  PDFString,
} from 'pdf-lib';
import * as pkijs from 'pkijs';
import { ensurePkijsEngine, OID, toArrayBuffer } from '../cms/cades-signed-data.builder.js';

export interface PdfSignatureReport {
  fieldName: string | null;
  subFilter: string | null;
  signerName: string | null;
  certificateSubject: string | null;
  certificateSerial: string | null;
  /** /M of the signature dictionary (claimed by the signer's system). */
  claimedSigningTime: Date | null;
  /** genTime of an RFC 3161 signature timestamp, when present. */
  timestampTime: Date | null;
  timestampValid: boolean | null;
  byteRange: [number, number, number, number];
  /** Signed bytes hash to messageDigest and the CMS signature verifies with the certificate. */
  integrityValid: boolean;
  /** Signer certificate chains to a trusted root (validated at the signing/timestamp time). */
  chainTrusted: boolean;
  coversWholeDocument: boolean;
  error: string | null;
}

export interface PdfVerificationReport {
  parsable: boolean;
  signatureCount: number;
  signatures: PdfSignatureReport[];
  /** Every signature is intact and trusted. */
  allSignaturesValid: boolean;
  /** Bytes exist after the last signed revision (any change made after the last signature). */
  modifiedAfterLastSignature: boolean;
  error: string | null;
}

const SUBJECT_LABELS: Record<string, string> = {
  '2.5.4.3': 'CN',
  '2.5.4.10': 'O',
  '2.5.4.11': 'OU',
  '2.5.4.6': 'C',
  '1.2.840.113549.1.9.1': 'E',
};

const TIME_STAMPING_EKU = '1.3.6.1.5.5.7.3.8';
let publicRoots: Buffer[] | undefined;
/** Public CA roots bundled with Node (Mozilla store), used only to trust public TSAs. */
function publicTimestampRoots(): Buffer[] {
  publicRoots ??= rootCertificates.flatMap((pem) => {
    try {
      return [new X509Certificate(pem).raw];
    } catch {
      return [];
    }
  });
  return publicRoots;
}

/**
 * Builds a path from `leafDer` to one of `anchorsDer` through `poolDer`, checking issuer
 * names, signatures and validity at `at`. Anchors are preferred at every step, so cross-signed
 * copies of a root shipped inside a token cannot divert the path.
 */
function chainsToAnchor(
  leafDer: Buffer,
  poolDer: Buffer[],
  anchorsDer: Buffer[],
  at: Date,
): boolean {
  const validAt = (cert: X509Certificate) =>
    new Date(cert.validFrom) <= at && at <= new Date(cert.validTo);
  const anchors = anchorsDer.map((der) => new X509Certificate(der));
  const pool = poolDer.map((der) => new X509Certificate(der));
  let current = new X509Certificate(leafDer);
  for (let depth = 0; depth < 8; depth += 1) {
    if (!validAt(current)) return false;
    if (anchors.some((anchor) => anchor.fingerprint256 === current.fingerprint256)) return true;
    const issuedBy = (issuer: X509Certificate) =>
      issuer.ca && current.checkIssued(issuer) && current.verify(issuer.publicKey);
    const anchor = anchors.find(issuedBy);
    if (anchor) return validAt(anchor);
    const next = pool.find(
      (candidate) => candidate.fingerprint256 !== current.fingerprint256 && issuedBy(candidate),
    );
    if (!next) return false;
    current = next;
  }
  return false;
}

export interface VerifyPdfOptions {
  /** Extra trust anchors for RFC 3161 tokens; defaults to the public roots bundled with Node. */
  timestampTrustedRootsDer?: Buffer[];
}

export async function verifyPdfSignatures(
  pdf: Buffer,
  trustedRootsDer: Buffer[],
  options: VerifyPdfOptions = {},
): Promise<PdfVerificationReport> {
  ensurePkijsEngine();
  let doc: PDFDocument;
  try {
    doc = await PDFDocument.load(pdf, { updateMetadata: false, ignoreEncryption: true });
  } catch (error) {
    return {
      parsable: false,
      signatureCount: 0,
      signatures: [],
      allSignaturesValid: false,
      modifiedAfterLastSignature: true,
      error: error instanceof Error ? error.message : 'The PDF cannot be parsed.',
    };
  }
  const trustedCerts = trustedRootsDer.map((der) => pkijs.Certificate.fromBER(toArrayBuffer(der)));
  const timestampAnchors = [
    ...trustedRootsDer,
    ...(options.timestampTrustedRootsDer ?? publicTimestampRoots()),
  ];
  const signatures: PdfSignatureReport[] = [];
  for (const { fieldName, dict } of signatureDictionaries(doc)) {
    signatures.push(await verifyOne(pdf, fieldName, dict, trustedCerts, timestampAnchors));
  }
  signatures.sort((a, b) => a.byteRange[2] + a.byteRange[3] - (b.byteRange[2] + b.byteRange[3]));
  const lastEnd = signatures.length
    ? Math.max(...signatures.map((s) => s.byteRange[2] + s.byteRange[3]))
    : 0;
  return {
    parsable: true,
    signatureCount: signatures.length,
    signatures,
    allSignaturesValid:
      signatures.length > 0 && signatures.every((s) => s.integrityValid && s.chainTrusted),
    modifiedAfterLastSignature: signatures.length > 0 && lastEnd !== pdf.length,
    error: null,
  };
}

function signatureDictionaries(
  doc: PDFDocument,
): Array<{ fieldName: string | null; dict: PDFDict }> {
  const result: Array<{ fieldName: string | null; dict: PDFDict }> = [];
  const acroForm = doc.catalog.lookupMaybe(PDFName.of('AcroForm'), PDFDict);
  const fields = acroForm?.lookupMaybe(PDFName.of('Fields'), PDFArray);
  const visit = (field: PDFDict) => {
    const kids = field.lookupMaybe(PDFName.of('Kids'), PDFArray);
    for (let i = 0; i < (kids?.size() ?? 0); i += 1) {
      const kid = kids!.lookup(i);
      if (kid instanceof PDFDict) visit(kid);
    }
    const value = field.get(PDFName.of('V'));
    const dict = value instanceof PDFRef ? doc.context.lookup(value) : value;
    if (dict instanceof PDFDict && dict.get(PDFName.of('ByteRange'))) {
      const name = field.lookupMaybe(PDFName.of('T'), PDFString, PDFHexString)?.decodeText();
      result.push({ fieldName: name ?? null, dict });
    }
  };
  for (let i = 0; i < (fields?.size() ?? 0); i += 1) {
    const field = fields!.lookup(i);
    if (field instanceof PDFDict) visit(field);
  }
  return result;
}

async function verifyOne(
  pdf: Buffer,
  fieldName: string | null,
  dict: PDFDict,
  trustedCerts: pkijs.Certificate[],
  timestampAnchors: Buffer[],
): Promise<PdfSignatureReport> {
  const byteRangeArray = dict.lookup(PDFName.of('ByteRange'), PDFArray);
  const byteRange = [0, 1, 2, 3].map((i) => byteRangeArray.lookup(i, PDFNumber).asNumber()) as [
    number,
    number,
    number,
    number,
  ];
  const text = (key: string) =>
    dict.lookupMaybe(PDFName.of(key), PDFString, PDFHexString)?.decodeText() ?? null;
  const subFilter = dict.lookupMaybe(PDFName.of('SubFilter'), PDFName)?.asString().slice(1) ?? null;
  const report: PdfSignatureReport = {
    fieldName,
    subFilter,
    signerName: text('Name'),
    certificateSubject: null,
    certificateSerial: null,
    claimedSigningTime: parsePdfDate(text('M')),
    timestampTime: null,
    timestampValid: null,
    byteRange,
    integrityValid: false,
    chainTrusted: false,
    coversWholeDocument: byteRange[2] + byteRange[3] === pdf.length,
    error: null,
  };
  try {
    const [start1, length1, start2, length2] = byteRange;
    if (start1 !== 0 || start2 < start1 + length1 || start2 + length2 > pdf.length) {
      throw new Error('The signature ByteRange is malformed.');
    }
    const contents = dict.lookup(PDFName.of('Contents'), PDFHexString).asBytes();
    const signedData = new pkijs.SignedData({
      schema: new pkijs.ContentInfo({
        schema: asn1js.fromBER(toArrayBuffer(contents)).result,
      }).content,
    });
    const signedBytes = toArrayBuffer(
      Buffer.concat([
        pdf.subarray(start1, start1 + length1),
        pdf.subarray(start2, start2 + length2),
      ]),
    );
    const signerCertificate = findSignerCertificate(signedData);
    if (signerCertificate) {
      report.certificateSubject = describeName(signerCertificate.subject);
      report.certificateSerial = Buffer.from(
        signerCertificate.serialNumber.valueBlock.valueHexView,
      ).toString('hex');
    }
    const timestamp = await readSignatureTimestamp(signedData, timestampAnchors);
    report.timestampTime = timestamp?.genTime ?? null;
    report.timestampValid = timestamp ? timestamp.valid : null;

    const integrity = await signedData
      .verify({ signer: 0, data: signedBytes, checkChain: false, extendedMode: true })
      .catch((error: { message?: string }) => {
        report.error = error.message ?? 'Signature verification failed.';
        return null;
      });
    report.integrityValid = Boolean(integrity?.signatureVerified);
    if (report.integrityValid) {
      const checkDate =
        (timestamp?.valid ? timestamp.genTime : null) ?? report.claimedSigningTime ?? new Date();
      const chain = await signedData
        .verify({
          signer: 0,
          data: signedBytes,
          checkChain: true,
          trustedCerts,
          checkDate,
          extendedMode: true,
        })
        .catch((error: { message?: string }) => {
          report.error = error.message ?? 'Certificate chain validation failed.';
          return null;
        });
      report.chainTrusted = Boolean(chain?.signerCertificateVerified);
    }
  } catch (error) {
    report.error = error instanceof Error ? error.message : 'Signature cannot be parsed.';
  }
  return report;
}

function findSignerCertificate(signedData: pkijs.SignedData): pkijs.Certificate | null {
  const sid = signedData.signerInfos[0]?.sid;
  const certificates = (signedData.certificates ?? []).filter(
    (cert): cert is pkijs.Certificate => cert instanceof pkijs.Certificate,
  );
  if (sid instanceof pkijs.IssuerAndSerialNumber) {
    return (
      certificates.find(
        (cert) => cert.serialNumber.isEqual(sid.serialNumber) && cert.issuer.isEqual(sid.issuer),
      ) ?? null
    );
  }
  return certificates[0] ?? null;
}

/** RFC 3161 token in the signer's unsigned attributes (PAdES-B-T). */
async function readSignatureTimestamp(
  signedData: pkijs.SignedData,
  anchorsDer: Buffer[],
): Promise<{ genTime: Date; valid: boolean } | null> {
  const signerInfo = signedData.signerInfos[0];
  const attribute = signerInfo?.unsignedAttrs?.attributes.find(
    (attr) => attr.type === OID.signatureTimeStampToken,
  );
  if (!attribute) return null;
  const tokenSignedData = new pkijs.SignedData({
    schema: new pkijs.ContentInfo({ schema: attribute.values[0] }).content,
  });
  const eContent = tokenSignedData.encapContentInfo.eContent;
  if (!eContent) return null;
  const tstInfo = pkijs.TSTInfo.fromBER(toArrayBuffer(Buffer.from(eContent.getValue())));
  const imprint = Buffer.from(tstInfo.messageImprint.hashedMessage.valueBlock.valueHexView);
  const expected = createHash('sha256')
    .update(Buffer.from(signerInfo.signature.valueBlock.valueHexView))
    .digest();
  const imprintMatches =
    tstInfo.messageImprint.hashAlgorithm.algorithmId === OID.sha256 && imprint.equals(expected);
  const tokenSignatureValid = await tokenSignedData
    .verify({
      signer: 0,
      // pkijs re-checks the TSTInfo imprint against this data (the time-stamped signature value).
      data: toArrayBuffer(Buffer.from(signerInfo.signature.valueBlock.valueHexView)),
      checkChain: false,
      extendedMode: true,
    })
    .then((result) => Boolean(result.signatureVerified))
    .catch(() => false);
  const tsaCertificate = findSignerCertificate(tokenSignedData);
  let tsaTrusted = false;
  if (tsaCertificate) {
    const der = (cert: pkijs.Certificate) => Buffer.from(cert.toSchema().toBER(false));
    const tsaDer = der(tsaCertificate);
    const pool = (tokenSignedData.certificates ?? [])
      .filter((cert): cert is pkijs.Certificate => cert instanceof pkijs.Certificate)
      .map(der);
    tsaTrusted =
      (new X509Certificate(tsaDer).keyUsage ?? []).includes(TIME_STAMPING_EKU) &&
      chainsToAnchor(tsaDer, pool, anchorsDer, tstInfo.genTime);
  }
  return {
    genTime: tstInfo.genTime,
    valid: imprintMatches && tokenSignatureValid && tsaTrusted,
  };
}

function describeName(name: pkijs.RelativeDistinguishedNames): string {
  return name.typesAndValues
    .map((tv) => `${SUBJECT_LABELS[tv.type] ?? tv.type}=${String(tv.value.valueBlock.value)}`)
    .join(', ');
}

function parsePdfDate(value: string | null): Date | null {
  const match =
    value && /^D:(\d{4})(\d{2})(\d{2})(\d{2})(\d{2})(\d{2})(Z|[+-]\d{2}'?\d{2}'?)?/.exec(value);
  if (!match) return null;
  const [, y, mo, d, h, mi, s, zone] = match;
  const offset =
    !zone || zone === 'Z' ? 'Z' : `${zone.slice(0, 3)}:${zone.replace(/'/g, '').slice(3, 5)}`;
  const date = new Date(`${y}-${mo}-${d}T${h}:${mi}:${s}${offset}`);
  return Number.isNaN(date.getTime()) ? null : date;
}
