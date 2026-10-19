import { Injectable, UnsupportedMediaTypeException } from '@nestjs/common';
import { createHash } from 'node:crypto';

@Injectable()
export class HashingService {
  hashBuffer(buffer: Buffer): string {
    return `0x${createHash('sha256').update(buffer).digest('hex')}`;
  }

  assertSupportedDocument(buffer: Buffer): void {
    if (!this.detectDocumentType(buffer)) {
      throw new UnsupportedMediaTypeException({
        message: 'Only PDF, PNG, and JPEG file contents are supported.',
        code: 'DOCUMENT_FILE_TYPE_UNSUPPORTED',
      });
    }
  }

  detectDocumentType(buffer: Buffer): 'PDF' | 'PNG' | 'JPEG' | null {
    if (buffer.subarray(0, 5).toString('ascii') === '%PDF-') return 'PDF';
    if (
      buffer.length >= 8 &&
      buffer.subarray(0, 8).equals(Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]))
    ) {
      return 'PNG';
    }
    if (buffer.length >= 3 && buffer[0] === 0xff && buffer[1] === 0xd8 && buffer[2] === 0xff) {
      return 'JPEG';
    }
    return null;
  }

  assertFinalPdf(buffer: Buffer): void {
    if (this.detectDocumentType(buffer) !== 'PDF') {
      throw new UnsupportedMediaTypeException({
        message: 'Only PDF file contents are supported for a final signed artifact.',
        code: 'FINAL_ARTIFACT_FILE_TYPE_UNSUPPORTED',
      });
    }
  }
}
