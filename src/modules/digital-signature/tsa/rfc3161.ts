import * as asn1js from 'asn1js';
import { createHash, randomBytes } from 'node:crypto';
import * as pkijs from 'pkijs';
import {
  buildSignedData,
  ensurePkijsEngine,
  OID,
  toArrayBuffer,
} from '../cms/cades-signed-data.builder.js';

/**
 * RFC 3161 time-stamp protocol helpers. For PAdES-B-T the TSA time-stamps the SHA-256 of the
 * CMS signature value; the returned TimeStampToken is stored as the signer's unsigned
 * signature-time-stamp attribute.
 */

/** Policy of the internal demo TSA, under the IANA documentation enterprise number (RFC 5612). */
export const DEMO_TSA_POLICY_OID = '1.3.6.1.4.1.32473.1.1';

export interface TimeStampRequest {
  der: Buffer;
  nonce: Buffer;
  imprint: Buffer;
}

export interface TimeStampResult {
  /** DER ContentInfo(SignedData(TSTInfo)). */
  token: Buffer;
  genTime: Date;
}

function messageImprint(imprint: Buffer): pkijs.MessageImprint {
  return new pkijs.MessageImprint({
    hashAlgorithm: new pkijs.AlgorithmIdentifier({ algorithmId: OID.sha256 }),
    hashedMessage: new asn1js.OctetString({ valueHex: toArrayBuffer(imprint) }),
  });
}

function positiveRandomInteger(bytes: number): Buffer {
  const value = randomBytes(bytes);
  value[0] = (value[0] & 0x7f) | 0x01;
  return value;
}

export function timestampImprint(signatureValue: Buffer): Buffer {
  return createHash('sha256').update(signatureValue).digest();
}

export function createTimeStampRequest(imprint: Buffer): TimeStampRequest {
  ensurePkijsEngine();
  const nonce = positiveRandomInteger(8);
  const request = new pkijs.TimeStampReq({
    version: 1,
    messageImprint: messageImprint(imprint),
    nonce: new asn1js.Integer({ valueHex: toArrayBuffer(nonce) }),
    certReq: true,
  });
  return { der: Buffer.from(request.toSchema().toBER(false)), nonce, imprint };
}

/** Validates status, imprint and nonce of a TSA response and extracts the token. */
export function parseTimeStampResponse(der: Buffer, request: TimeStampRequest): TimeStampResult {
  ensurePkijsEngine();
  const response = pkijs.TimeStampResp.fromBER(toArrayBuffer(der));
  const status = response.status.status;
  if ((status !== 0 && status !== 1) || !response.timeStampToken) {
    throw new Error(`The TSA rejected the request (PKIStatus ${status}).`);
  }
  const tstInfo = readTstInfo(response.timeStampToken);
  const imprint = Buffer.from(tstInfo.messageImprint.hashedMessage.valueBlock.valueHexView);
  if (
    tstInfo.messageImprint.hashAlgorithm.algorithmId !== OID.sha256 ||
    !imprint.equals(request.imprint)
  ) {
    throw new Error('The TSA response does not time-stamp the requested hash.');
  }
  const nonce = tstInfo.nonce
    ? Buffer.from(tstInfo.nonce.valueBlock.valueHexView)
    : Buffer.alloc(0);
  if (!stripLeadingZeros(nonce).equals(stripLeadingZeros(request.nonce))) {
    throw new Error('The TSA response nonce does not match the request.');
  }
  return {
    token: Buffer.from(response.timeStampToken.toSchema().toBER(false)),
    genTime: tstInfo.genTime,
  };
}

export function readTstInfo(token: pkijs.ContentInfo): pkijs.TSTInfo {
  const signedData = new pkijs.SignedData({ schema: token.content });
  const eContent = signedData.encapContentInfo.eContent;
  if (signedData.encapContentInfo.eContentType !== OID.tstInfo || !eContent) {
    throw new Error('The time-stamp token carries no TSTInfo.');
  }
  return pkijs.TSTInfo.fromBER(toArrayBuffer(Buffer.from(eContent.getValue())));
}

export interface LocalTsaSigner {
  /** DER chain: TSA certificate first, then the demo root. */
  certificateChain: Buffer[];
  signHash: (hash: Buffer) => Promise<Buffer>;
}

/** Issues a TimeStampToken locally (internal demo TSA, used when the public TSA is unreachable). */
export async function issueTimeStampToken(
  request: TimeStampRequest,
  tsa: LocalTsaSigner,
  genTime = new Date(),
): Promise<TimeStampResult> {
  ensurePkijsEngine();
  // Second precision keeps the GeneralizedTime encoding canonical for every validator.
  const time = new Date(Math.floor(genTime.getTime() / 1000) * 1000);
  const tstInfo = new pkijs.TSTInfo({
    version: 1,
    policy: DEMO_TSA_POLICY_OID,
    messageImprint: messageImprint(request.imprint),
    serialNumber: new asn1js.Integer({ valueHex: toArrayBuffer(positiveRandomInteger(16)) }),
    genTime: time,
    accuracy: new pkijs.Accuracy({ seconds: 1 }),
    nonce: new asn1js.Integer({ valueHex: toArrayBuffer(request.nonce) }),
  });
  const content = Buffer.from(tstInfo.toSchema().toBER(false));
  const { cms } = await buildSignedData({
    contentType: OID.tstInfo,
    content,
    contentDigest: createHash('sha256').update(content).digest(),
    certificateChain: tsa.certificateChain,
    signHash: tsa.signHash,
  });
  return { token: cms, genTime: time };
}

function stripLeadingZeros(value: Buffer): Buffer {
  let index = 0;
  while (index < value.length - 1 && value[index] === 0) index += 1;
  return value.subarray(index);
}
