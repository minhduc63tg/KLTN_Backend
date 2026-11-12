import * as asn1js from 'asn1js';
import { createHash, webcrypto } from 'node:crypto';
import * as pkijs from 'pkijs';

/**
 * Builds a detached CAdES signature (ETSI EN 319 122-1 baseline B) for embedding in a PDF with
 * SubFilter ETSI.CAdES.detached. The private-key operation is delegated to `signHash`, so the
 * same builder serves a local keystore and a remote signing service (CSC signatures/signHash).
 */

export const OID = {
  data: '1.2.840.113549.1.7.1',
  signedData: '1.2.840.113549.1.7.2',
  contentType: '1.2.840.113549.1.9.3',
  messageDigest: '1.2.840.113549.1.9.4',
  signingCertificateV2: '1.2.840.113549.1.9.16.2.47',
  signatureTimeStampToken: '1.2.840.113549.1.9.16.2.14',
  tstInfo: '1.2.840.113549.1.9.16.1.4',
  sha256: '2.16.840.1.101.3.4.2.1',
  rsaEncryption: '1.2.840.113549.1.1.1',
} as const;

/** pkijs/asn1js expect a standalone ArrayBuffer, not a (possibly pooled) Node Buffer view. */
export function toArrayBuffer(buffer: Uint8Array): ArrayBuffer {
  return new Uint8Array(buffer).buffer as ArrayBuffer;
}

let engineReady = false;
export function ensurePkijsEngine(): void {
  if (engineReady) return;
  pkijs.setEngine(
    'node-webcrypto',
    new pkijs.CryptoEngine({ name: 'node-webcrypto', crypto: webcrypto as unknown as Crypto }),
  );
  engineReady = true;
}

export interface CadesSignatureRequest {
  /** SHA-256 of the signed content (for PDFs: the ByteRange digest). */
  contentDigest: Buffer;
  /** DER certificates, signer first, then issuing CA(s). */
  certificateChain: Buffer[];
  /** Receives SHA-256(DER(signedAttrs)) and returns a raw RSASSA-PKCS1-v1_5 signature. */
  signHash: (hash: Buffer) => Promise<Buffer>;
  /** Optional RFC 3161 hook: receives the signature value, returns a TimeStampToken (DER). */
  timestamp?: (signatureValue: Buffer) => Promise<Buffer>;
}

export interface CadesSignatureResult {
  cms: Buffer;
  signedAttributesHash: Buffer;
  signatureValue: Buffer;
}

export async function buildCadesDetachedSignature(
  request: CadesSignatureRequest,
): Promise<CadesSignatureResult> {
  return buildSignedData({
    contentType: OID.data,
    contentDigest: request.contentDigest,
    certificateChain: request.certificateChain,
    signHash: request.signHash,
    unsignedAttributes: request.timestamp
      ? async (signatureValue) => [
          new pkijs.Attribute({
            type: OID.signatureTimeStampToken,
            values: [
              asn1js.fromBER(toArrayBuffer(await request.timestamp!(signatureValue))).result,
            ],
          }),
        ]
      : undefined,
  });
}

export interface SignedDataRequest {
  /** eContentType, e.g. id-data for PDFs or id-ct-TSTInfo for timestamp tokens. */
  contentType: string;
  /** Encapsulated content; omitted for detached signatures. */
  content?: Buffer;
  /** SHA-256 of the content (messageDigest). */
  contentDigest: Buffer;
  certificateChain: Buffer[];
  signHash: (hash: Buffer) => Promise<Buffer>;
  unsignedAttributes?: (signatureValue: Buffer) => Promise<pkijs.Attribute[]>;
}

/** CMS SignedData with contentType, messageDigest and ESS signing-certificate-v2 signed. */
export async function buildSignedData(request: SignedDataRequest): Promise<CadesSignatureResult> {
  ensurePkijsEngine();
  if (request.contentDigest.length !== 32) throw new Error('A SHA-256 content digest is required.');
  if (request.certificateChain.length === 0) throw new Error('The certificate chain is empty.');
  const certificates = request.certificateChain.map((der) =>
    pkijs.Certificate.fromBER(toArrayBuffer(der)),
  );
  const signer = certificates[0];

  const signedAttrs = new pkijs.SignedAndUnsignedAttributes({
    type: 0,
    attributes: [
      new pkijs.Attribute({
        type: OID.contentType,
        values: [new asn1js.ObjectIdentifier({ value: request.contentType })],
      }),
      new pkijs.Attribute({
        type: OID.messageDigest,
        values: [new asn1js.OctetString({ valueHex: toArrayBuffer(request.contentDigest) })],
      }),
      new pkijs.Attribute({
        type: OID.signingCertificateV2,
        values: [signingCertificateV2(request.certificateChain[0], signer)],
      }),
    ],
  });
  // The signature covers the DER of the attributes encoded as a SET (tag 0x31), not [0].
  const signedAttrsDer = new Uint8Array(signedAttrs.toSchema().toBER(false));
  signedAttrsDer[0] = 0x31;
  const signedAttributesHash = createHash('sha256').update(signedAttrsDer).digest();
  const signatureValue = await request.signHash(signedAttributesHash);

  const signerInfo = new pkijs.SignerInfo({
    version: 1,
    sid: new pkijs.IssuerAndSerialNumber({
      issuer: signer.issuer,
      serialNumber: signer.serialNumber,
    }),
    digestAlgorithm: new pkijs.AlgorithmIdentifier({ algorithmId: OID.sha256 }),
    signedAttrs,
    signatureAlgorithm: new pkijs.AlgorithmIdentifier({
      algorithmId: OID.rsaEncryption,
      algorithmParams: new asn1js.Null(),
    }),
    signature: new asn1js.OctetString({ valueHex: toArrayBuffer(signatureValue) }),
  });
  const unsigned = await request.unsignedAttributes?.(signatureValue);
  if (unsigned?.length) {
    signerInfo.unsignedAttrs = new pkijs.SignedAndUnsignedAttributes({
      type: 1,
      attributes: unsigned,
    });
  }

  const encapContentInfo = new pkijs.EncapsulatedContentInfo({ eContentType: request.contentType });
  if (request.content) {
    // Assigned after construction: the pkijs constructor would re-encode it as a constructed
    // (BER) OCTET STRING, while RFC 3161 tokens must carry a DER-encoded TSTInfo.
    encapContentInfo.eContent = new asn1js.OctetString({
      valueHex: toArrayBuffer(request.content),
    });
  }
  const signedData = new pkijs.SignedData({
    // Version 3 is required when the encapsulated content type is not id-data (RFC 5652 §5.1).
    version: request.contentType === OID.data ? 1 : 3,
    encapContentInfo,
    digestAlgorithms: [new pkijs.AlgorithmIdentifier({ algorithmId: OID.sha256 })],
    certificates,
    signerInfos: [signerInfo],
  });
  const contentInfo = new pkijs.ContentInfo({
    contentType: OID.signedData,
    content: signedData.toSchema(true),
  });
  return {
    cms: Buffer.from(contentInfo.toSchema().toBER(false)),
    signedAttributesHash,
    signatureValue,
  };
}

/** ESS signing-certificate-v2 (RFC 5035) binding the signer certificate to the signature. */
function signingCertificateV2(certificateDer: Buffer, certificate: pkijs.Certificate) {
  const issuerSerial = new asn1js.Sequence({
    value: [
      new asn1js.Sequence({
        value: [
          // GeneralName.directoryName [4] is EXPLICIT because Name is a CHOICE.
          new asn1js.Constructed({
            idBlock: { tagClass: 3, tagNumber: 4 },
            value: [certificate.issuer.toSchema()],
          }),
        ],
      }),
      new asn1js.Integer({ valueHex: certificate.serialNumber.valueBlock.valueHexView }),
    ],
  });
  const essCertIdV2 = new asn1js.Sequence({
    value: [
      // hashAlgorithm is omitted because SHA-256 is the DEFAULT.
      new asn1js.OctetString({
        valueHex: toArrayBuffer(createHash('sha256').update(certificateDer).digest()),
      }),
      issuerSerial,
    ],
  });
  return new asn1js.Sequence({ value: [new asn1js.Sequence({ value: [essCertIdV2] })] });
}
