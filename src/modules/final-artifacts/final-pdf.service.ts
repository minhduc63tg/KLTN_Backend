import { ConflictException, Injectable } from '@nestjs/common';
import fontkit from '@pdf-lib/fontkit';
import { readFile } from 'node:fs/promises';
import { createRequire } from 'node:module';
import { PDFDocument, rgb, type PDFFont, type PDFPage } from 'pdf-lib';
import { HashingService } from '../hashing/hashing.service.js';

const require = createRequire(import.meta.url);
// Each Fontsource subset covers a different Unicode range (basic Latin, Latin Extended,
// Vietnamese), so text must be drawn with whichever subset actually contains each glyph.
const FONT_SUBSETS = ['latin', 'vietnamese', 'latin-ext'] as const;
const fontPath = (subset: string, weight: 400 | 700): string =>
  require.resolve(`@fontsource/noto-sans/files/noto-sans-${subset}-${weight}-normal.woff`);

class FontStack {
  private readonly sets: Set<number>[];

  constructor(private readonly fonts: PDFFont[]) {
    this.sets = fonts.map((font) => new Set(font.getCharacterSet()));
  }

  private segments(text: string): Array<{ font: PDFFont; text: string }> {
    const result: Array<{ font: PDFFont; text: string }> = [];
    for (const char of text.normalize('NFC')) {
      const codePoint = char.codePointAt(0) ?? 0;
      const index = this.sets.findIndex((set) => set.has(codePoint));
      // Unknown glyphs fall back to '?' instead of rendering a missing-glyph box.
      const resolved = index === -1 ? this.sets.findIndex((set) => set.has(63)) : index;
      const font = this.fonts[Math.max(resolved, 0)];
      const out = index === -1 ? '?' : char;
      const last = result[result.length - 1];
      if (last && last.font === font) last.text += out;
      else result.push({ font, text: out });
    }
    return result;
  }

  widthOfTextAtSize(text: string, size: number): number {
    return this.segments(text).reduce(
      (total, segment) => total + segment.font.widthOfTextAtSize(segment.text, size),
      0,
    );
  }

  draw(
    page: PDFPage,
    text: string,
    options: { x: number; y: number; size: number; color?: ReturnType<typeof rgb> },
  ): void {
    let x = options.x;
    for (const segment of this.segments(text)) {
      page.drawText(segment.text, { ...options, x, font: segment.font });
      x += segment.font.widthOfTextAtSize(segment.text, options.size);
    }
  }
}

export interface FinalPdfSignatureInput {
  signerId: string;
  fullName: string;
  email: string;
  signerRole: string | null;
  signedAt: string;
  authorizationMethod: 'ACCOUNT_SESSION' | 'GUEST_OTP';
  sourceDocumentHash: string;
  signatureImageHash: string;
  signatureBytes: Buffer;
}

export interface FinalPdfInput {
  artifactId: string;
  documentType: 'CONTRACT' | 'APPENDIX';
  documentId: string;
  documentCode: string;
  documentTitle: string;
  sourceFileHash: string;
  sourceBytes: Buffer;
  generatedAt: Date;
  evidenceHash: string;
  evidenceManifest: Buffer;
  signatures: FinalPdfSignatureInput[];
}

@Injectable()
export class FinalPdfService {
  constructor(private readonly hashingService: HashingService) {}

  async create(input: FinalPdfInput): Promise<Buffer> {
    const pdf = await PDFDocument.create();
    pdf.setTitle(`Final signed ${input.documentType.toLowerCase()} ${input.documentCode}`);
    pdf.setSubject(
      'Electronic-signature evidence package; not a certificate-based PAdES signature',
    );
    pdf.setAuthor('Electronic Contract System');
    pdf.setCreator('Electronic Contract Backend');
    pdf.setProducer('pdf-lib');
    pdf.setCreationDate(input.generatedAt);
    pdf.setModificationDate(input.generatedAt);

    await this.appendSource(pdf, input.sourceBytes);
    await this.attachExactSource(pdf, input.sourceBytes, input.generatedAt);
    pdf.registerFontkit(fontkit);
    const loadStack = async (weight: 400 | 700): Promise<FontStack> => {
      const embedded = await Promise.all(
        FONT_SUBSETS.map(async (subset) =>
          pdf.embedFont(await readFile(fontPath(subset, weight)), { subset: true }),
        ),
      );
      return new FontStack(embedded);
    };
    const [font, boldFont] = await Promise.all([loadStack(400), loadStack(700)]);
    await this.appendSummaryPage(pdf, font, boldFont, input);
    for (const signature of input.signatures) {
      await this.appendSignaturePage(pdf, font, boldFont, signature);
    }

    await pdf.attach(input.evidenceManifest, 'signing-evidence.json', {
      mimeType: 'application/json',
      description: 'Canonical UTF-8 signing evidence manifest',
      creationDate: input.generatedAt,
      modificationDate: input.generatedAt,
    });

    return Buffer.from(await pdf.save({ useObjectStreams: false }));
  }

  private async attachExactSource(
    pdf: PDFDocument,
    sourceBytes: Buffer,
    generatedAt: Date,
  ): Promise<void> {
    const sourceType = this.hashingService.detectDocumentType(sourceBytes);
    if (!sourceType) return;
    const file = {
      PDF: { name: 'source-document.pdf', mimeType: 'application/pdf' },
      PNG: { name: 'source-document.png', mimeType: 'image/png' },
      JPEG: { name: 'source-document.jpg', mimeType: 'image/jpeg' },
    }[sourceType];
    if (!file) return;
    await pdf.attach(sourceBytes, file.name, {
      mimeType: file.mimeType,
      description: 'Exact frozen source bytes used to produce this evidence package',
      creationDate: generatedAt,
      modificationDate: generatedAt,
    });
  }

  private async appendSource(pdf: PDFDocument, sourceBytes: Buffer): Promise<void> {
    const sourceType = this.hashingService.detectDocumentType(sourceBytes);
    if (sourceType === 'PDF') {
      try {
        const sourcePdf = await PDFDocument.load(sourceBytes);
        const pages = await pdf.copyPages(sourcePdf, sourcePdf.getPageIndices());
        for (const page of pages) pdf.addPage(page);
        return;
      } catch {
        throw new ConflictException({
          message: 'The frozen source PDF cannot be merged into the final artifact.',
          code: 'SOURCE_PDF_MERGE_FAILED',
        });
      }
    }
    if (sourceType !== 'PNG' && sourceType !== 'JPEG') {
      throw new ConflictException({
        message: 'The frozen source document has an unsupported format.',
        code: 'SOURCE_DOCUMENT_FORMAT_UNSUPPORTED',
      });
    }

    const page = pdf.addPage([595.28, 841.89]);
    const image =
      sourceType === 'PNG' ? await pdf.embedPng(sourceBytes) : await pdf.embedJpg(sourceBytes);
    const availableWidth = page.getWidth() - 72;
    const availableHeight = page.getHeight() - 72;
    const scale = Math.min(availableWidth / image.width, availableHeight / image.height, 1);
    page.drawImage(image, {
      x: (page.getWidth() - image.width * scale) / 2,
      y: (page.getHeight() - image.height * scale) / 2,
      width: image.width * scale,
      height: image.height * scale,
    });
  }

  private async appendSummaryPage(
    pdf: PDFDocument,
    font: FontStack,
    boldFont: FontStack,
    input: FinalPdfInput,
  ): Promise<void> {
    const page = pdf.addPage([595.28, 841.89]);
    let y = 790;
    y = this.drawLine(page, boldFont, 18, 'FINAL SIGNED ARTIFACT', y);
    y -= 8;
    const values = [
      ['Format', 'SIGNED_PDF_V1'],
      ['Artifact ID', input.artifactId],
      ['Document type', input.documentType],
      ['Document ID', input.documentId],
      ['Code', input.documentCode],
      ['Title', input.documentTitle],
      ['Generated at', input.generatedAt.toISOString()],
      ['Source SHA-256', input.sourceFileHash],
      ['Evidence SHA-256', input.evidenceHash],
      ['Signer count', String(input.signatures.length)],
    ];
    for (const [label, value] of values) {
      y = this.drawWrapped(page, font, 10, `${label}: ${value}`, y);
      y -= 5;
    }
    this.drawWrapped(
      page,
      font,
      9,
      'The exact source file and UTF-8 evidence manifest are embedded as attachments. This package records electronic-signature evidence; it is not a certificate-based PAdES digital signature. The PDF hash is computed after finalization and stored by the backend.',
      y - 12,
    );
  }

  private async appendSignaturePage(
    pdf: PDFDocument,
    font: FontStack,
    boldFont: FontStack,
    signature: FinalPdfSignatureInput,
  ): Promise<void> {
    const page = pdf.addPage([595.28, 841.89]);
    let y = 790;
    y = this.drawLine(page, boldFont, 16, 'SIGNER EVIDENCE', y);
    y -= 8;
    const values = [
      ['Signer ID', signature.signerId],
      ['Name', signature.fullName],
      ['Email', signature.email],
      ['Role', signature.signerRole ?? ''],
      ['Signed at', signature.signedAt],
      ['Authorization', signature.authorizationMethod],
      ['Source SHA-256', signature.sourceDocumentHash],
      ['Signature SHA-256', signature.signatureImageHash],
    ];
    for (const [label, value] of values) {
      y = this.drawWrapped(page, font, 10, `${label}: ${value}`, y);
      y -= 4;
    }

    const signatureType = this.hashingService.detectDocumentType(signature.signatureBytes);
    if (signatureType !== 'PNG' && signatureType !== 'JPEG') {
      throw new ConflictException({
        message: 'A stored signature image cannot be embedded into the final artifact.',
        code: 'SIGNATURE_IMAGE_FORMAT_UNSUPPORTED',
      });
    }
    const image =
      signatureType === 'PNG'
        ? await pdf.embedPng(signature.signatureBytes)
        : await pdf.embedJpg(signature.signatureBytes);
    const maxWidth = 360;
    const maxHeight = 180;
    const scale = Math.min(maxWidth / image.width, maxHeight / image.height, 1);
    page.drawRectangle({
      x: 54,
      y: Math.max(70, y - maxHeight - 25),
      width: maxWidth + 24,
      height: maxHeight + 24,
      borderColor: rgb(0.75, 0.75, 0.75),
      borderWidth: 1,
    });
    page.drawImage(image, {
      x: 66,
      y: Math.max(82, y - image.height * scale - 13),
      width: image.width * scale,
      height: image.height * scale,
    });
  }

  private drawLine(page: PDFPage, font: FontStack, size: number, text: string, y: number): number {
    font.draw(page, text, { x: 54, y, size, color: rgb(0.08, 0.12, 0.2) });
    return y - size - 6;
  }

  private drawWrapped(page: PDFPage, font: FontStack, size: number, text: string, y: number): number {
    const maxWidth = page.getWidth() - 108;
    const words = text.split(' ');
    let line = '';
    for (const word of words) {
      const candidate = line ? `${line} ${word}` : word;
      if (font.widthOfTextAtSize(candidate, size) <= maxWidth) {
        line = candidate;
      } else {
        font.draw(page, line, { x: 54, y, size });
        y -= size + 4;
        line = word;
      }
    }
    if (line) font.draw(page, line, { x: 54, y, size });
    return y - size - 4;
  }
}
