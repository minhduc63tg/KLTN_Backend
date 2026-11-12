import { Injectable, Logger } from '@nestjs/common';
import type { PdfSignatureVerificationDto } from '../dto/pdf-signature-verification.dto.js';
import { CaDemoService } from '../pki/ca-demo.service.js';
import { verifyPdfSignatures } from './pdf-signature-verifier.js';

/**
 * Validates the PAdES signatures inside an uploaded PDF. Signer certificates are trusted only
 * when they chain to the internal demo CA root; RFC 3161 time-stamps may also come from public
 * TSAs (trusted through the public roots bundled with Node).
 */
@Injectable()
export class PdfSignatureVerificationService {
  private readonly logger = new Logger(PdfSignatureVerificationService.name);

  constructor(private readonly caDemo: CaDemoService) {}

  async verify(pdf: Buffer): Promise<PdfSignatureVerificationDto> {
    let trustedRoots: Buffer[] = [];
    try {
      trustedRoots = [this.caDemo.getRootCertificateDer()];
    } catch (error) {
      // Without the demo root, integrity is still checked but no signer chain can be trusted.
      this.logger.warn(
        `Demo CA root unavailable for signature verification: ${error instanceof Error ? error.message : String(error)}`,
      );
    }
    const report = await verifyPdfSignatures(pdf, trustedRoots);
    return {
      parsable: report.parsable,
      signatureCount: report.signatureCount,
      allSignaturesValid: report.allSignaturesValid,
      modifiedAfterLastSignature: report.modifiedAfterLastSignature,
      error: report.error,
      signatures: report.signatures.map((signature) => ({
        fieldName: signature.fieldName,
        signerName: signature.signerName,
        certificateSubject: signature.certificateSubject,
        certificateSerial: signature.certificateSerial,
        claimedSigningTime: signature.claimedSigningTime?.toISOString() ?? null,
        timestampTime: signature.timestampTime?.toISOString() ?? null,
        timestampValid: signature.timestampValid,
        integrityValid: signature.integrityValid,
        chainTrusted: signature.chainTrusted,
        coversWholeDocument: signature.coversWholeDocument,
        error: signature.error,
      })),
    };
  }
}

/**
 * Verdict for an uploaded PDF: null when it carries no certificate-based signature (legacy
 * evidence PDFs), otherwise true only if every signature is valid and nothing follows the last.
 */
export function pdfSignaturesVerdict(result: PdfSignatureVerificationDto | null): boolean | null {
  if (!result) return null;
  if (!result.parsable) return false;
  if (result.signatureCount === 0) return null;
  return result.allSignaturesValid && !result.modifiedAfterLastSignature;
}
