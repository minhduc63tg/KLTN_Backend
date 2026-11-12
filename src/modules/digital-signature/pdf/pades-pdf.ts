import { createHash } from 'node:crypto';
import {
  degrees,
  drawImage,
  drawText,
  PDFArray,
  PDFDict,
  PDFDocument,
  PDFHexString,
  PDFName,
  PDFNumber,
  PDFRef,
  PDFString,
  popGraphicsState,
  pushGraphicsState,
  rgb,
  type PDFOperator,
} from 'pdf-lib';
import { FontStack } from './pdf-font-stack.js';
import { appendIncrementalUpdate, serializePdfObject } from './pdf-incremental-writer.js';

/**
 * PAdES (ETSI EN 319 142-1) signature embedding, independent of where the private key lives.
 *
 * Flow: `preparePdfSignature` appends an incremental update that fills an existing empty
 * signature field and reserves /Contents, then returns the SHA-256 of the ByteRange. Any
 * signing backend turns that digest into a CMS (see cades-signed-data.builder.ts), and
 * `embedCmsSignature` writes it into the reserved hole.
 */

export const PADES_SUB_FILTER = 'ETSI.CAdES.detached';
const BYTE_RANGE_PLACEHOLDER = '[0 0000000000 0000000000 0000000000]';
const DEFAULT_CONTENTS_BYTES = 24_576;

export interface SignatureFieldSpec {
  fieldName: string;
  pageIndex: number;
  /** x, y, width, height in PDF user space of the target page. */
  rect: [number, number, number, number];
}

/** Adds empty, locked signature fields; call on the unsigned base document before saving it. */
export function addEmptySignatureFields(pdf: PDFDocument, fields: SignatureFieldSpec[]): void {
  const context = pdf.context;
  const fieldRefs: PDFRef[] = [];
  for (const field of fields) {
    const page = pdf.getPage(field.pageIndex);
    const [x, y, width, height] = field.rect;
    const widget = context.obj({
      Type: 'Annot',
      Subtype: 'Widget',
      FT: 'Sig',
      T: PDFString.of(field.fieldName),
      Rect: [x, y, x + width, y + height],
      F: 132, // Print + Locked
      P: page.ref,
    });
    const ref = context.register(widget);
    page.node.addAnnot(ref);
    fieldRefs.push(ref);
  }
  const acroForm = context.obj({ Fields: fieldRefs, SigFlags: 3 });
  pdf.catalog.set(PDFName.of('AcroForm'), context.register(acroForm));
}

export interface SignatureAppearanceInput {
  image?: { bytes: Buffer; type: 'PNG' | 'JPEG' };
  lines: string[];
}

export interface PrepareSignatureInput {
  pdf: Buffer;
  fieldName: string;
  signingTime: Date;
  signerName: string;
  reason?: string;
  location?: string;
  appearance: SignatureAppearanceInput;
  contentsBytes?: number;
}

export interface PreparedPdfSignature {
  pdf: Buffer;
  byteRange: [number, number, number, number];
  /** SHA-256 over the two ByteRange segments: the CMS messageDigest. */
  digest: Buffer;
  contentsBytes: number;
}

export async function preparePdfSignature(
  input: PrepareSignatureInput,
): Promise<PreparedPdfSignature> {
  const contentsBytes = input.contentsBytes ?? DEFAULT_CONTENTS_BYTES;
  const doc = await PDFDocument.load(input.pdf, { updateMetadata: false });
  if (doc.context.trailerInfo.Encrypt) throw new Error('Encrypted PDFs cannot be signed.');
  const previousLargest = doc.context.largestObjectNumber;

  const { ref: fieldRef, dict: field } = findSignatureField(doc, input.fieldName);
  if (field.get(PDFName.of('V'))) {
    throw new Error(`Signature field ${input.fieldName} is already signed.`);
  }
  const rect = field.lookup(PDFName.of('Rect'), PDFArray);
  const [x1, y1, x2, y2] = [0, 1, 2, 3].map((i) => rect.lookup(i, PDFNumber).asNumber());
  const width = Math.abs(x2 - x1);
  const height = Math.abs(y2 - y1);

  const appearanceRef = await buildAppearance(doc, width, height, input.appearance);
  const signatureRef = doc.context.nextRef();
  field.set(PDFName.of('V'), signatureRef);
  field.set(PDFName.of('AP'), doc.context.obj({ N: appearanceRef }));
  await doc.flush();

  const objects = doc.context
    .enumerateIndirectObjects()
    .filter(([ref]) => ref.objectNumber > previousLargest || ref === fieldRef)
    .map(([ref, object]) => ({ ref, body: serializePdfObject(object) }));
  const placeholderHex = '0'.repeat(contentsBytes * 2);
  const signatureDict = [
    '<<',
    '/Type /Sig',
    '/Filter /Adobe.PPKLite',
    `/SubFilter /${PADES_SUB_FILTER}`,
    `/ByteRange ${BYTE_RANGE_PLACEHOLDER}`,
    `/Contents <${placeholderHex}>`,
    `/M ${toPdfDate(input.signingTime)}`,
    `/Name ${PDFHexString.fromText(input.signerName).toString()}`,
    ...(input.reason ? [`/Reason ${PDFHexString.fromText(input.reason).toString()}`] : []),
    ...(input.location ? [`/Location ${PDFHexString.fromText(input.location).toString()}`] : []),
    '>>',
  ].join('\n');
  objects.push({ ref: signatureRef, body: Buffer.from(signatureDict, 'latin1') });

  const { pdf, offsets } = appendIncrementalUpdate(input.pdf, objects, {
    size: doc.context.largestObjectNumber + 1,
    root: doc.context.trailerInfo.Root!,
    info: doc.context.trailerInfo.Info,
    id: doc.context.trailerInfo.ID,
  });

  const signatureOffset = offsets.get(signatureRef.objectNumber)!;
  const byteRangeOffset = pdf.indexOf(BYTE_RANGE_PLACEHOLDER, signatureOffset, 'latin1');
  const contentsOffset =
    pdf.indexOf('/Contents <', signatureOffset, 'latin1') + '/Contents '.length;
  if (byteRangeOffset < 0 || contentsOffset < signatureOffset) {
    throw new Error('Signature placeholders were not found in the incremental update.');
  }
  const contentsEnd = contentsOffset + placeholderHex.length + 2;
  const byteRange: [number, number, number, number] = [
    0,
    contentsOffset,
    contentsEnd,
    pdf.length - contentsEnd,
  ];
  const byteRangeText = `[${byteRange.join(' ')}]`.padEnd(BYTE_RANGE_PLACEHOLDER.length, ' ');
  if (byteRangeText.length !== BYTE_RANGE_PLACEHOLDER.length) {
    throw new Error('The PDF is too large for the ByteRange placeholder.');
  }
  pdf.write(byteRangeText, byteRangeOffset, 'latin1');

  return { pdf, byteRange, digest: digestByteRange(pdf, byteRange), contentsBytes };
}

export function embedCmsSignature(prepared: PreparedPdfSignature, cms: Buffer): Buffer {
  if (cms.length > prepared.contentsBytes) {
    throw new Error(
      `CMS signature (${cms.length} bytes) exceeds the reserved ${prepared.contentsBytes} bytes.`,
    );
  }
  const output = Buffer.from(prepared.pdf);
  output.write(cms.toString('hex'), prepared.byteRange[1] + 1, 'latin1');
  return output;
}

export function digestByteRange(
  pdf: Buffer,
  byteRange: readonly [number, number, number, number],
): Buffer {
  const [start1, length1, start2, length2] = byteRange;
  return createHash('sha256')
    .update(pdf.subarray(start1, start1 + length1))
    .update(pdf.subarray(start2, start2 + length2))
    .digest();
}

export function findSignatureField(
  doc: PDFDocument,
  fieldName: string,
): { ref: PDFRef; dict: PDFDict } {
  const acroForm = doc.catalog.lookupMaybe(PDFName.of('AcroForm'), PDFDict);
  const fields = acroForm?.lookupMaybe(PDFName.of('Fields'), PDFArray);
  for (let i = 0; i < (fields?.size() ?? 0); i += 1) {
    const ref = fields!.get(i);
    if (!(ref instanceof PDFRef)) continue;
    const dict = doc.context.lookup(ref, PDFDict);
    const name = dict.lookupMaybe(PDFName.of('T'), PDFString, PDFHexString)?.decodeText();
    if (name === fieldName && dict.get(PDFName.of('FT')) === PDFName.of('Sig')) {
      return { ref, dict };
    }
  }
  throw new Error(`Signature field ${fieldName} was not found.`);
}

async function buildAppearance(
  doc: PDFDocument,
  width: number,
  height: number,
  appearance: SignatureAppearanceInput,
): Promise<PDFRef> {
  const fonts = await FontStack.embed(doc, 400);
  const padding = 6;
  const color = rgb(0.08, 0.12, 0.3);
  const operators: PDFOperator[] = [pushGraphicsState()];
  const resources: { Font: Record<string, PDFRef>; XObject: Record<string, PDFRef> } = {
    Font: {},
    XObject: {},
  };
  fonts.fonts.forEach((font, index) => (resources.Font[`F${index}`] = font.ref));

  const usableWidth = width - padding * 2;
  let textSize = 7.5;
  for (const line of appearance.lines) {
    while (textSize > 5 && fonts.widthOfTextAtSize(line, textSize) > usableWidth) textSize -= 0.25;
  }
  const lineHeight = textSize + 2;
  let y = padding + (appearance.lines.length - 1) * lineHeight;
  for (const line of appearance.lines) {
    let x = padding;
    for (const segment of fonts.segments(line)) {
      operators.push(
        ...drawText(segment.font.encodeText(segment.text), {
          color,
          font: `F${segment.fontIndex}`,
          size: textSize,
          rotate: degrees(0),
          xSkew: degrees(0),
          ySkew: degrees(0),
          x,
          y,
        }),
      );
      x += segment.font.widthOfTextAtSize(segment.text, textSize);
    }
    y -= lineHeight;
  }

  if (appearance.image) {
    const image =
      appearance.image.type === 'PNG'
        ? await doc.embedPng(appearance.image.bytes)
        : await doc.embedJpg(appearance.image.bytes);
    resources.XObject.Im0 = image.ref;
    const textTop = padding + appearance.lines.length * lineHeight + 4;
    const boxHeight = height - textTop - padding;
    const scale = Math.min(usableWidth / image.width, boxHeight / image.height, 1);
    operators.push(
      ...drawImage('Im0', {
        x: padding,
        y: textTop + (boxHeight - image.height * scale) / 2,
        width: image.width * scale,
        height: image.height * scale,
        rotate: degrees(0),
        xSkew: degrees(0),
        ySkew: degrees(0),
      }),
    );
  }
  operators.push(popGraphicsState());

  const stream = doc.context.formXObject(operators, {
    BBox: [0, 0, width, height],
    Resources: resources,
  });
  return doc.context.register(stream);
}

function toPdfDate(date: Date): string {
  const pad = (value: number) => String(value).padStart(2, '0');
  return (
    `(D:${date.getUTCFullYear()}${pad(date.getUTCMonth() + 1)}${pad(date.getUTCDate())}` +
    `${pad(date.getUTCHours())}${pad(date.getUTCMinutes())}${pad(date.getUTCSeconds())}+00'00')`
  );
}
