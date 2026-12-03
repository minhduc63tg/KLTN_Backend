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
    const trustedRoots = this.caDemo.getTrustedRootCertificatesDer();
    const trustAnchorAvailable = trustedRoots.length > 0;
    if (!trustAnchorAvailable) {
      // Integrity is still checked, but no signer chain can be trusted on this server.
      this.logger.warn(
        `No internal demo CA root found in ${this.caDemo.pkiDirectory}; signer certificates cannot be trusted. Run npm run pki:init or set PKI_DIR.`,
      );
    }
    const report = await verifyPdfSignatures(pdf, trustedRoots);
    return {
      trustAnchorAvailable,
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
        error:
          !trustAnchorAvailable && signature.integrityValid
            ? 'Máy chủ xác minh chưa nạp chứng thư gốc của CA nội bộ (thư mục PKI_DIR), nên chưa thể xác nhận người ký.'
            : signature.error,
      })),
    };
  }
}

/**
 * Verdict for an uploaded PDF: null when it carries no certificate-based signature (legacy
 * evidence PDFs), otherwise true only if every signature is valid, every embedded RFC 3161
 * time-stamp is valid (B-B signatures without one are accepted) and nothing follows the last.
 */
export function pdfSignaturesVerdict(result: PdfSignatureVerificationDto | null): boolean | null {
  if (!result) return null;
  if (!result.parsable) return false;
  if (result.signatureCount === 0) return null;
  const intactAndComplete =
    result.signatures.every((signature) => signature.integrityValid) &&
    !result.modifiedAfterLastSignature;
  // Without a trust anchor the server cannot judge the signers (nor a time-stamp from the
  // internal TSA, which chains to the same root): not a failure of the file.
  if (result.trustAnchorAvailable === false) return intactAndComplete ? null : false;
  // A present but invalid time-stamp means the signing time cannot be trusted.
  const timestampsValid = result.signatures.every(
    (signature) => signature.timestampValid !== false,
  );
  return result.allSignaturesValid && timestampsValid && !result.modifiedAfterLastSignature;
}
