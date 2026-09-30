import { PDFDocument } from 'pdf-lib';
import { HashingService } from '../hashing/hashing.service.js';
import { FinalPdfService } from './final-pdf.service.js';

describe('FinalPdfService', () => {
  const hashingService = new HashingService();
  const service = new FinalPdfService(hashingService);

  it('preserves source pages and appends summary plus signer evidence pages', async () => {
    const source = await PDFDocument.create();
    source.addPage([300, 400]);
    const sourceBytes = Buffer.from(await source.save());
    const signatureBytes = Buffer.from(
      'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mNk+A8AAQUBAScY42YAAAAASUVORK5CYII=',
      'base64',
    );
    const evidenceManifest = Buffer.from('{"formatVersion":"SIGNED_PDF_V1"}', 'utf8');
    const generatedAt = new Date('2026-09-15T00:00:00.000Z');

    const result = await service.create({
      artifactId: 'ef686408-28ce-4c96-8fef-7652fffd834a',
      documentType: 'CONTRACT',
      documentId: 'bc8d6683-3a11-43aa-9f65-60b6172defa4',
      documentCode: 'HD-001',
      documentTitle: 'Hợp đồng thử nghiệm',
      sourceFileHash: hashingService.hashBuffer(sourceBytes),
      sourceBytes,
      generatedAt,
      evidenceHash: hashingService.hashBuffer(evidenceManifest),
      evidenceManifest,
      signatures: [
        {
          signerId: '89e77018-11c7-4306-9df2-e2e2b50bc010',
          fullName: 'Nguyễn Văn A',
          email: 'signer@example.com',
          signerRole: 'Bên A',
          signedAt: generatedAt.toISOString(),
          authorizationMethod: 'ACCOUNT_SESSION',
          sourceDocumentHash: hashingService.hashBuffer(sourceBytes),
          signatureImageHash: hashingService.hashBuffer(signatureBytes),
          signatureBytes,
        },
      ],
    });

    expect(result.subarray(0, 5).toString('ascii')).toBe('%PDF-');
    const finalPdf = await PDFDocument.load(result);
    expect(finalPdf.getPageCount()).toBe(3);
    expect(finalPdf.getTitle()).toContain('HD-001');
    expect(result.toString('latin1')).toContain('source-document.pdf');
    expect(result.toString('latin1')).toContain('signing-evidence.json');
  });
});
