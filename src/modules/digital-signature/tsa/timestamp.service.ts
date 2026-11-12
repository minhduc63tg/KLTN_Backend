import { Injectable, Logger, ServiceUnavailableException } from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import { pemToDer, rsaSignSha256Hash } from '../pki/ca-demo.js';
import { CaDemoService } from '../pki/ca-demo.service.js';
import {
  createTimeStampRequest,
  issueTimeStampToken,
  parseTimeStampResponse,
  timestampImprint,
  type TimeStampResult,
} from './rfc3161.js';

export const DEFAULT_TSA_URL = 'http://timestamp.digicert.com';

export type PadesLevel = 'B-B' | 'B-T';

export interface SignatureTimestamp extends TimeStampResult {
  source: 'REMOTE_TSA' | 'DEMO_TSA';
}

/**
 * Obtains RFC 3161 signature time-stamps (PAdES-B-T). Only a SHA-256 hash of the signature
 * value leaves the server. The public TSA is tried first; when it fails the internal demo TSA
 * (certificate issued by the internal demo CA) answers instead, unless TSA_FALLBACK=none.
 */
@Injectable()
export class TimestampService {
  private readonly logger = new Logger(TimestampService.name);

  constructor(
    private readonly config: ConfigService,
    private readonly caDemo: CaDemoService,
  ) {}

  get padesLevel(): PadesLevel {
    return this.config.get<string>('PADES_LEVEL') === 'B-B' ? 'B-B' : 'B-T';
  }

  async timestampSignature(signatureValue: Buffer): Promise<SignatureTimestamp> {
    const request = createTimeStampRequest(timestampImprint(signatureValue));
    const url = this.config.get<string>('TSA_URL') || DEFAULT_TSA_URL;
    const remoteDisabled = url === 'none';
    if (!remoteDisabled) {
      try {
        const response = await fetch(url, {
          method: 'POST',
          headers: {
            'Content-Type': 'application/timestamp-query',
            Accept: 'application/timestamp-reply',
          },
          body: new Uint8Array(request.der),
          signal: AbortSignal.timeout(this.config.get<number>('TSA_TIMEOUT_MS') ?? 10_000),
        });
        if (!response.ok) throw new Error(`HTTP ${response.status}`);
        const result = parseTimeStampResponse(Buffer.from(await response.arrayBuffer()), request);
        return { ...result, source: 'REMOTE_TSA' };
      } catch (error) {
        if (this.config.get<string>('TSA_FALLBACK') === 'none') {
          throw new ServiceUnavailableException({
            message: 'The time-stamping authority is unavailable.',
            code: 'TSA_UNAVAILABLE',
          });
        }
        this.logger.warn(
          `Public TSA ${url} failed (${error instanceof Error ? error.message : String(error)}); using the internal demo TSA.`,
        );
      }
    }
    const tsa = this.caDemo.getTimeStampingAuthority();
    const result = await issueTimeStampToken(request, {
      certificateChain: [pemToDer(tsa.certificatePem), this.caDemo.getRootCertificateDer()],
      signHash: async (hash) => rsaSignSha256Hash(tsa.privateKeyPem, hash),
    });
    return { ...result, source: 'DEMO_TSA' };
  }
}
