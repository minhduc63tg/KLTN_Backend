import { PDFArray, PDFRef, type PDFObject } from 'pdf-lib';

/**
 * Minimal PDF incremental-update writer (ISO 32000-1 §7.5.6).
 *
 * pdf-lib can only rewrite a whole document, which would invalidate every signature already in
 * the file. Signing therefore appends new/changed objects plus a classic cross-reference section
 * whose trailer points back to the previous one through /Prev. The original bytes are never
 * touched, so earlier ByteRanges stay valid.
 */
export interface IncrementalObject {
  ref: PDFRef;
  /** Serialized object body, without the "n g obj" header and "endobj" footer. */
  body: Buffer;
}

export interface IncrementalTrailer {
  size: number;
  root: PDFObject;
  info?: PDFObject;
  id?: PDFObject;
}

export interface IncrementalUpdateResult {
  pdf: Buffer;
  /** Absolute byte offset of every written object, keyed by object number. */
  offsets: Map<number, number>;
}

export function serializePdfObject(object: PDFObject): Buffer {
  const size = object.sizeInBytes();
  const bytes = new Uint8Array(size);
  object.copyBytesInto(bytes, 0);
  return Buffer.from(bytes);
}

export function findLastStartXref(pdf: Buffer): number {
  const tail = pdf.subarray(Math.max(0, pdf.length - 4096)).toString('latin1');
  const index = tail.lastIndexOf('startxref');
  if (index === -1) throw new Error('The PDF has no startxref marker.');
  const match = /^startxref\s+(\d+)/.exec(tail.slice(index));
  if (!match) throw new Error('The PDF startxref marker is malformed.');
  return Number(match[1]);
}

export function appendIncrementalUpdate(
  original: Buffer,
  objects: IncrementalObject[],
  trailer: IncrementalTrailer,
): IncrementalUpdateResult {
  if (objects.length === 0) throw new Error('An incremental update needs at least one object.');
  const previousXref = findLastStartXref(original);
  const chunks: Buffer[] = [original];
  let length = original.length;
  const push = (chunk: Buffer | string): void => {
    const buffer = typeof chunk === 'string' ? Buffer.from(chunk, 'latin1') : chunk;
    chunks.push(buffer);
    length += buffer.length;
  };
  if (original[original.length - 1] !== 0x0a) push('\n');

  const sorted = [...objects].sort((a, b) => a.ref.objectNumber - b.ref.objectNumber);
  const offsets = new Map<number, number>();
  for (const object of sorted) {
    if (offsets.has(object.ref.objectNumber)) {
      throw new Error(`Object ${object.ref.objectNumber} appears twice in one update.`);
    }
    offsets.set(object.ref.objectNumber, length);
    push(`${object.ref.objectNumber} ${object.ref.generationNumber} obj\n`);
    push(object.body);
    push('\nendobj\n');
  }

  const xrefOffset = length;
  push('xref\n');
  // Group consecutive object numbers into cross-reference subsections.
  let index = 0;
  while (index < sorted.length) {
    let end = index;
    while (
      end + 1 < sorted.length &&
      sorted[end + 1].ref.objectNumber === sorted[end].ref.objectNumber + 1
    ) {
      end += 1;
    }
    push(`${sorted[index].ref.objectNumber} ${end - index + 1}\n`);
    for (let i = index; i <= end; i += 1) {
      const offset = offsets.get(sorted[i].ref.objectNumber)!;
      const generation = sorted[i].ref.generationNumber;
      push(`${String(offset).padStart(10, '0')} ${String(generation).padStart(5, '0')} n\r\n`);
    }
    index = end + 1;
  }

  const entries = [
    `/Size ${trailer.size}`,
    `/Root ${serializePdfObject(trailer.root).toString('latin1')}`,
    ...(trailer.info ? [`/Info ${serializePdfObject(trailer.info).toString('latin1')}`] : []),
    ...(trailer.id && trailer.id instanceof PDFArray
      ? [`/ID ${serializePdfObject(trailer.id).toString('latin1')}`]
      : []),
    `/Prev ${previousXref}`,
  ];
  push(`trailer\n<<\n${entries.join('\n')}\n>>\nstartxref\n${xrefOffset}\n%%EOF\n`);
  return { pdf: Buffer.concat(chunks, length), offsets };
}
