import { UnsupportedMediaTypeException } from '@nestjs/common';
import { HashingService } from './hashing.service.js';

describe('HashingService', () => {
  const service = new HashingService();

  it('returns a deterministic canonical SHA-256 hash', () => {
    expect(service.hashBuffer(Buffer.from('electronic-contract'))).toBe(
      '0xdce50976dada7d09b050ad72d784d46138416d38219dd15f1879b802232b1db9',
    );
  });

  it('checks the file signature rather than trusting MIME metadata', () => {
    expect(() => service.assertSupportedDocument(Buffer.from('%PDF-1.7 document'))).not.toThrow();
    expect(() => service.assertSupportedDocument(Buffer.from('not actually a PDF'))).toThrow(
      UnsupportedMediaTypeException,
    );
  });
});
