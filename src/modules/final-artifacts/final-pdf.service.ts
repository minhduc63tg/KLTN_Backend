import { ConflictException, Injectable } from '@nestjs/common';
import { PDFDocument, rgb, type PDFPage } from 'pdf-lib';
import { addEmptySignatureFields } from '../digital-signature/pdf/pades-pdf.js';
import { FontStack } from '../digital-signature/pdf/pdf-font-stack.js';
import { HashingService } from '../hashing/hashing.service.js';

export const PADES_FORMAT_VERSION = 'PADES_V1';
/** Box on each signer page that receives the visible PAdES signature appearance. */
const SIGNATURE_FIELD_RECT: [number, number, number, number] = [54, 440, 420, 210];

export function signatureFieldName(signerId: string): string {
  return `Signature_${signerId}`;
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

export interface PadesBaseSignerInput {
  signerId: string;
  fullName: string;
  email: string;
  signerRole: string | null;
  authorizationMethod: 'ACCOUNT_SESSION' | 'GUEST_OTP';
}

export interface PadesBaseInput {
  documentType: 'CONTRACT' | 'APPENDIX';
  documentId: string;
  documentCode: string;
  documentTitle: string;
  sourceFileHash: string;
  sourceBytes: Buffer;
  generatedAt: Date;
  signers: PadesBaseSignerInput[];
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
    const [font, boldFont] = await Promise.all([
      FontStack.embed(pdf, 400),
      FontStack.embed(pdf, 700),
    ]);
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

  /**
   * Unsigned base document for certificate-based signing: source pages, a summary page and one
   * page per signer holding an empty signature field. Signers fill their field one by one with
   * incremental PAdES updates, so nothing may be added to this document afterwards.
   */
  async createPadesBase(input: PadesBaseInput): Promise<Buffer> {
    const pdf = await PDFDocument.create();
    pdf.setTitle(`Signed ${input.documentType.toLowerCase()} ${input.documentCode}`);
    pdf.setSubject(
      'PAdES digital signatures made with certificates issued by the internal demo CA (chữ ký số dùng chứng thư do CA nội bộ cấp)',
    );
    pdf.setAuthor('Electronic Contract System');
    pdf.setCreator('Electronic Contract Backend');
    pdf.setProducer('pdf-lib');
    pdf.setCreationDate(input.generatedAt);
    pdf.setModificationDate(input.generatedAt);

    await this.appendSource(pdf, input.sourceBytes);
    await this.attachExactSource(pdf, input.sourceBytes, input.generatedAt);
    const [font, boldFont] = await Promise.all([
      FontStack.embed(pdf, 400),
      FontStack.embed(pdf, 700),
    ]);

    const summary = pdf.addPage([595.28, 841.89]);
    let y = this.drawLine(summary, boldFont, 18, 'SIGNED DOCUMENT', 790) - 8;
    const values = [
      ['Format', PADES_FORMAT_VERSION],
      ['Document type', input.documentType],
      ['Document ID', input.documentId],
      ['Code', input.documentCode],
      ['Title', input.documentTitle],
      ['Prepared at', input.generatedAt.toISOString()],
      ['Source SHA-256', input.sourceFileHash],
      ['Signer count', String(input.signers.length)],
    ];
    for (const [label, value] of values) {
      y = this.drawWrapped(summary, font, 10, `${label}: ${value}`, y) - 5;
    }
    this.drawWrapped(
      summary,
      font,
      9,
      'Each signer page carries a PAdES digital signature (chữ ký số dùng chứng thư do CA nội bộ cấp). Signatures are applied as incremental updates in signing order; validate them in a PDF reader after importing the internal demo CA root certificate. The exact source file is embedded as an attachment. The final PDF hash is anchored on the blockchain.',
      y - 12,
    );

    const firstSignerPage = pdf.getPageCount();
    for (const signer of input.signers) {
      const page = pdf.addPage([595.28, 841.89]);
      let lineY = this.drawLine(page, boldFont, 16, 'SIGNER', 790) - 8;
      const signerValues = [
        ['Signer ID', signer.signerId],
        ['Name', signer.fullName],
        ['Email', signer.email],
        ['Role', signer.signerRole ?? ''],
        [
          'Authorization',
          signer.authorizationMethod === 'ACCOUNT_SESSION'
            ? 'Registered account session'
            : 'Guest email OTP',
        ],
      ];
      for (const [label, value] of signerValues) {
        lineY = this.drawWrapped(page, font, 10, `${label}: ${value}`, lineY) - 4;
      }
      const [x, fieldY, width, height] = SIGNATURE_FIELD_RECT;
      page.drawRectangle({
        x: x - 1,
        y: fieldY - 1,
        width: width + 2,
        height: height + 2,
        borderColor: rgb(0.75, 0.75, 0.75),
        borderWidth: 1,
      });
    }
    addEmptySignatureFields(
      pdf,
      input.signers.map((signer, index) => ({
        fieldName: signatureFieldName(signer.signerId),
        pageIndex: firstSignerPage + index,
        rect: SIGNATURE_FIELD_RECT,
      })),
    );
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

  private drawWrapped(
    page: PDFPage,
    font: FontStack,
    size: number,
    text: string,
    y: number,
  ): number {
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
