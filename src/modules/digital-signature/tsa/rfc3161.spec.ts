import * as asn1js from 'asn1js';
import * as pkijs from 'pkijs';
import { toArrayBuffer } from '../cms/cades-signed-data.builder.js';
import { createRootCa, issueCertificate, pemToDer, rsaSignSha256Hash } from '../pki/ca-demo.js';
import {
  createTimeStampRequest,
  DEMO_TSA_POLICY_OID,
  issueTimeStampToken,
  parseTimeStampResponse,
  readTstInfo,
  timestampImprint,
} from './rfc3161.js';

const root = createRootCa({ commonName: 'TSA Spec Root (CA nội bộ)' });
const tsaPair = issueCertificate(
  root,
  { commonName: 'Spec TSA (CA nội bộ)' },
  { profile: 'TIME_STAMPING', validDays: 30 },
);
const tsa = {
  certificateChain: [pemToDer(tsaPair.certificatePem), pemToDer(root.certificatePem)],
  signHash: async (hash: Buffer) => rsaSignSha256Hash(tsaPair.privateKeyPem, hash),
};

function wrapResponse(token: Buffer, status = 0): Buffer {
  const response = new pkijs.TimeStampResp({
    status: new pkijs.PKIStatusInfo({ status }),
    ...(status === 0
      ? {
          timeStampToken: new pkijs.ContentInfo({
            schema: asn1js.fromBER(toArrayBuffer(token)).result,
          }),
        }
      : {}),
  });
  return Buffer.from(response.toSchema().toBER(false));
}

describe('RFC 3161 time-stamps', () => {
  it('issues demo TSA tokens bound to the imprint and nonce, verifiable against the root', async () => {
    const imprint = timestampImprint(Buffer.from('signature value'));
    const request = createTimeStampRequest(imprint);
    const issued = await issueTimeStampToken(request, tsa, new Date('2026-11-12T03:04:05.678Z'));
    expect(issued.genTime.toISOString()).toBe('2026-11-12T03:04:05.000Z');

    const parsed = parseTimeStampResponse(wrapResponse(issued.token), request);
    expect(parsed.genTime.toISOString()).toBe('2026-11-12T03:04:05.000Z');
    const contentInfo = new pkijs.ContentInfo({
      schema: asn1js.fromBER(toArrayBuffer(parsed.token)).result,
    });
    expect(readTstInfo(contentInfo).policy).toBe(DEMO_TSA_POLICY_OID);

    const verified = await new pkijs.SignedData({ schema: contentInfo.content }).verify({
      signer: 0,
      data: toArrayBuffer(Buffer.from('signature value')),
      checkChain: true,
      trustedCerts: [pkijs.Certificate.fromBER(toArrayBuffer(pemToDer(root.certificatePem)))],
      checkDate: parsed.genTime,
      extendedMode: true,
    });
    expect(verified.signatureVerified && verified.signerCertificateVerified).toBe(true);
  }, 60_000);

  it('rejects responses for another hash, another nonce, or a refused status', async () => {
    const request = createTimeStampRequest(timestampImprint(Buffer.from('a')));
    const otherHash = await issueTimeStampToken(
      createTimeStampRequest(timestampImprint(Buffer.from('b'))),
      tsa,
    );
    expect(() => parseTimeStampResponse(wrapResponse(otherHash.token), request)).toThrow(
      'requested hash',
    );
    const otherNonce = await issueTimeStampToken(
      { ...createTimeStampRequest(request.imprint), imprint: request.imprint },
      tsa,
    );
    expect(() => parseTimeStampResponse(wrapResponse(otherNonce.token), request)).toThrow('nonce');
    expect(() => parseTimeStampResponse(wrapResponse(Buffer.alloc(0), 2), request)).toThrow(
      'rejected',
    );
  }, 60_000);
});
