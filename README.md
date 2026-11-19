# Electronic Contract Backend

NestJS backend for electronic contract management, signing, AI-assisted extraction, and blockchain integrity anchoring.

## Requirements

- Node.js 22.12 or newer (Node 24 LTS is recommended for future Prisma upgrades).
- npm.
- A Neon PostgreSQL project with pooled and direct connection strings.

## Local Setup

1. Copy `.env.example` to `.env`.
2. Set `DATABASE_URL` to the Neon pooled connection string (the hostname contains `-pooler`).
3. Set `DIRECT_URL` to the Neon direct connection string for Prisma migrations.
4. Install and prepare the project:

```powershell
npm.cmd install --cache .npm-cache
npm.cmd run prisma:generate
npm.cmd run prisma:migrate:deploy
npm.cmd run start:dev
```

The API is exposed at `http://localhost:3000/api/v1`; Swagger is available at `http://localhost:3000/api/v1/docs`.

## Polygon Amoy Setup

See [the Amoy setup and recovery guide](../HUONG_DAN_POLYGON_AMOY.md). Deploy the registry from `KLTN-Blockchain` first, then merge its printed chain/registry/deployment metadata into the existing backend `.env` along with the dedicated testnet wallet key. Do not replace database/authentication configuration or reuse public Hardhat keys. Amoy is Chain ID `80002` and uses test POL for gas.

Historical local anchors remain in the database and do not block anchoring the same signed source/final PDF on a different chain/registry. New transactions establish a new anchoring time; they cannot restore lost local-chain timestamps. Recovery of missing evidence is explicit and owner-only, not triggered by a verification GET. See the guide for `release-missing`, verification reason codes and RPC log-range limits. The registry is already deployed on Amoy and the backend `.env` points to it; end-to-end testing on Amoy is still pending.

## AI Contract Q&A

Owners and registered signers can ask Gemini questions about a single document through `/api/v1/ai/chat/*`. Apply migration `20261108010000_ai_contract_chat` first. Optional settings (see `.env.example`): `GEMINI_CHAT_MODEL`, `GEMINI_CHAT_TIMEOUT_MS`, `AI_CHAT_RATE_LIMIT_COUNT`, `AI_CHAT_RATE_LIMIT_WINDOW_SECONDS`, `AI_CHAT_DAILY_LIMIT`. Answers are advisory, cite the source text and are not legal advice.

## Authentication and First Administrator

Public authentication endpoints are available under `/api/v1/auth`. Refresh tokens are rotated and only their SHA-256 hashes are stored in `user_sessions`; passwords use Argon2id.

To create or promote the first administrator, set the three `ADMIN_BOOTSTRAP_*` values in `.env`, then explicitly run:

```powershell
npm.cmd run admin:seed
```

The command never resets the password of an existing account; it only promotes that account to `ADMIN`. Remove the bootstrap password from `.env` after the command succeeds.

## Demo Contract Data

To create a repeatable demo workspace, configure Cloudinary plus an existing owner email in
`DEMO_OWNER_EMAIL` (or leave it empty to use `ADMIN_BOOTSTRAP_EMAIL`), then run:

```powershell
npm.cmd run demo:seed
```

The seed creates two realistic partners and three `DRAFT` contracts, each with a generated PDF,
server-computed SHA-256 hash, and managed Cloudinary Contract Version. Contract codes are stable
(`DEMO-SW-2026-001`, `DEMO-NDA-2026-002`, and `DEMO-MA-2026-003`), so reruns skip existing
contracts and do not overwrite user edits. The seed intentionally leaves `extracted_data` empty;
use the AI endpoint or frontend review panel to produce a real Gemini result.

## Contract Domain

All Partner, Contract, Contract Version, and Appendix endpoints require `Authorization: Bearer <access-token>`. Business records are scoped to the authenticated owner; an `ADMIN` account does not automatically gain access to another user's contracts.

Contract versions are created with `POST /api/v1/contracts/:id/versions`; the server assigns the next positive version number. Appendices are created with `POST /api/v1/contracts/:contractId/appendices`; both endpoints accept `multipart/form-data` field `file`, upload the bytes to Cloudinary, and compute the canonical file hash on the server. Appendices keep their file metadata directly—there is no appendix version table.

Contract Version and Appendix documents accept PDF, PNG, or JPEG files up to 20 MiB. They are stored as Cloudinary `raw` resources; avatar and signature images use separate image policies. Configure `CLOUD_NAME`, `CLOUD_API_KEY`, and `CLOUD_API_SECRET` before testing uploads.

File hashes must use this canonical form:

```text
0x + 64 lowercase hexadecimal characters
```

Contract and appendix mutations are currently limited to `DRAFT` records. Later signing modules will own business status transitions.

## Signing Evidence and Final Artifacts

Registered and guest signing endpoints accept `multipart/form-data` with a PNG/JPEG
`signature` file and explicit `consent=true`. The backend hashes the signature bytes and
atomically records evidence bound to the frozen source-document hash. Guest authorization
continues to require the scoped OTP signing token.

Each document records its `signatureFormat` when signing starts (`DOCUMENT_SIGNATURE_FORMAT`,
default `PADES`); documents whose signing started earlier keep `LEGACY_EVIDENCE`.

- `PADES` (`PADES_V1`): every signer adds a PAdES signature to the document's PDF at the moment
  they sign — see "Certificate-based PDF Signatures" below. After the final signer, the latest
  signed revision is registered as the final artifact as-is (no re-rendering or re-upload).
- `LEGACY_EVIDENCE` (`SIGNED_PDF_V1`): after the final signer completes, the backend generates
  an electronic-signature evidence PDF (source pages, signature images, evidence manifest);
  it carries no certificate-based signature.

In both cases the final PDF is hashed and its immutable metadata stored. Owners can read or
retry generation through:

```text
POST|GET /api/v1/contracts/:contractId/final-artifact
POST|GET /api/v1/appendices/:appendixId/final-artifact
```

New Contract/Appendix anchor batches contain two Merkle leaves: the frozen source hash and the
final signed artifact hash. The final artifact can be verified through:

```text
GET  /api/v1/blockchain/verify/final-artifact/:id
POST /api/v1/blockchain/verify/final-artifact/:id/file
```

The POST verification route accepts a PDF up to 50 MiB as multipart field `file`. For an
uploaded PDF the response also contains `pdfSignatures` (one entry per PAdES signature) and
`checks.pdfSignaturesValid`; `verified` is false when any signature is broken, untrusted, or
followed by later changes, even if the file hash matches the anchor. The same applies to the
public QR file check and the guest receipt verification. `pdfSignatures` only reports what is
read from the uploaded file itself.
The web final-artifact card provides separate actions for stored-hash verification and
uploading the PDF held by the user. These actions report independent checks; verifying a
stored hash alone does not verify a downloaded copy.

Owners can publish a separate public QR/link for an anchored final PDF:

```text
POST /api/v1/qr/final-artifact/:id
GET  /api/v1/public/verification/:code
POST /api/v1/public/verification/:code/file
```

Final-PDF codes return `targetType: FINAL_ARTIFACT` and verify the final-artifact leaf,
not the source-document leaf. They support 50 MiB PDFs; existing source-document codes
still support PDF/PNG/JPEG up to 20 MiB. Publishing requires an owner and a confirmed
anchor for the final artifact. Rotating a final-PDF code only invalidates its previous
final-PDF code, not the source-document code. Public responses expose document metadata
and integrity checks, never the artifact URL, internal IDs, or signer evidence.

Apply migration `20261019010000_public_final_artifact_verification` with
`npm run prisma:migrate:deploy` and regenerate the client with `npm run prisma:generate`
before starting this version. The additive migration preserves existing public codes.
The QR is shared separately from the already-hashed PDF; it does not modify its bytes.

Stored raw
documents and final artifacts currently use Cloudinary public secure URLs; replace this with
authorized/signed delivery before production.

## Certificate-based PDF Signatures (PAdES)

Signatures are PAdES baseline signatures (`ETSI.CAdES.detached`) made with **certificates
issued by the internal demo CA** ("chữ ký số dùng chứng thư do CA nội bộ cấp"). They are not
issued by a licensed certification service provider; a PDF reader trusts them only after the
demo root certificate is imported.

- Level: `PADES_LEVEL=B-T` (default) adds an RFC 3161 signature time-stamp; `B-B` has none.
  Only the SHA-256 of the signature value is sent to the TSA. `TSA_URL` (default
  `http://timestamp.digicert.com`) is tried first; with `TSA_FALLBACK=local` the internal demo
  TSA answers when it fails, with `none` the signing fails instead (`TSA_TIMEOUT_MS`).
- Flow per signer, inside one READ COMMITTED transaction holding a per-document advisory lock
  (also taken by decline): the first signer builds revision 0 (source pages, summary page, one
  page per signer with an empty signature field); each signer then appends one incremental
  update that fills their field (visible appearance with the signature image), signs the
  ByteRange digest, uploads the new revision and records `signed_pdf_revisions` plus evidence
  (`certificateSerial`, `padesLevel`, `timestampAt`, `signedRevisionHash`). On failure nothing
  is recorded as signed and uploaded revisions are deleted.
- The evidence manifest can no longer be embedded in the PDF (that would invalidate the
  signatures); its canonical JSON is stored in the `FINAL_SIGNED_ARTIFACT_CREATED` audit log
  and covered by `evidenceHash`.
- Providers (`src/modules/digital-signature`): everything above depends only on the
  `SigningProvider` interface, shaped after the Cloud Signature Consortium model
  (credentials/list → credentials/info → credentials/authorize → signatures/signHash).
  `SIGNING_PROVIDER=local` (default) uses `LocalKeystoreProvider`: certificates are issued on
  first use (365 days per user, 30 days per guest signer row) and private keys are kept in
  server-side PKCS#12 keystores whose passwords derive from `SIGNING_KEYSTORE_SECRET`.
  `SIGNING_PROVIDER=remote-ca` binds `RemoteCAProvider`, a skeleton that throws
  `REMOTE_CA_NOT_IMPLEMENTED`; no vendor endpoint is assumed.

Setup:

```bash
# .env: SIGNING_KEYSTORE_SECRET (>= 32 chars, not a JWT secret), CA_DEMO_KEY_PASSPHRASE (>= 16)
npm run pki:init            # writes pki/root-ca.crt, encrypted root/TSA keys (git-ignored)
npm run prisma:migrate:deploy
```

`GET /api/v1/pki/root-ca.crt` downloads the demo root. In Adobe Acrobat Reader: Preferences →
Signatures → Identities & Trusted Certificates → Trusted Certificates → Import, then Edit
Trust → "Use this certificate as a trusted root". Re-running `pki:init --force` replaces the
root and archives the old one in `pki/previous-roots/`; signer certificates are re-issued on
next use, while PDFs signed under an archived root still verify. A relative `PKI_DIR` is
resolved against the current directory, then the backend root, so starting the API from another
folder still finds the CA; the startup log prints the loaded root fingerprint (or a warning).
Never keep the `.env.example` placeholder values for `SIGNING_KEYSTORE_SECRET` or
`CA_DEMO_KEY_PASSPHRASE`. To change them on an existing setup: run
`CA_DEMO_KEY_PASSPHRASE_OLD=<old> CA_DEMO_KEY_PASSPHRASE=<new> npm run pki:rotate-passphrase`
(re-encrypts the CA keys, same root); a new `SIGNING_KEYSTORE_SECRET` makes old keystores
unreadable, so those credentials are revoked and re-issued on the signer's next signature
(signatures already in PDFs are unaffected). Use the same values on every server.
Every server that verifies uploaded PDFs needs the same `pki/` folder (it is git-ignored: copy
it privately). Without it, verification reports `pdfSignatures.trustAnchorAvailable: false`
instead of blaming the file.

Known limits of this demo setup: the server holds the signers' keys (authorization relies on
the account session or guest OTP, not a PIN only the signer knows); certificates have no
CRL/OCSP, so readers report that revocation could not be checked; signatures are not LTV
enabled (PAdES-B-LT/B-LTA are out of scope).

`npx tsx scripts/pades-spike.ts <dir>` produces a standalone two-signer sample (one DigiCert
and one demo-TSA time-stamp) plus tampered/appended copies for manual checks.

## Reliable Blockchain Submission

Contract and Appendix anchor requests broadcast once, persist the transaction hash and deployment
identity, then return HTTP `202` with status `SUBMITTED`. They no longer wait synchronously for the
transaction receipt. Read the owner-scoped status endpoint until it reaches `CONFIRMED` or `FAILED`:

```text
GET /api/v1/blockchain/anchors/:batchId
```

A background worker claims due batches with an expiring database lease, observes receipts, retries
transient RPC failures with backoff, and records block data, confirmations, on-chain batch ID, or a
terminal failure. Configure the integration as one complete group:

```text
BLOCKCHAIN_RPC_URL
BLOCKCHAIN_PRIVATE_KEY
CONTRACT_ADDRESS
BLOCKCHAIN_NETWORK_KEY
BLOCKCHAIN_CHAIN_ID
BLOCKCHAIN_DEPLOYMENT_ID
BLOCKCHAIN_REQUIRED_CONFIRMATIONS
```

The interval, batch size, lease, retry delay, and enable switch are documented in `.env.example`.
Use a dedicated non-production wallet for local/testnet work. The current nonce manager is scoped to
one API process; a multi-instance production deployment requires distributed nonce coordination.

## AI Contract Extraction

Owners can request structured extraction from a managed PDF, PNG, or JPEG Contract Version while
the Contract is still `DRAFT`:

```text
POST /api/v1/contracts/:contractId/versions/:versionId/extraction
Content-Type: application/json

{ "refresh": false }
```

The backend downloads the Cloudinary source, verifies its SHA-256 hash, temporarily uploads it to
Gemini, requests schema-constrained JSON, validates and normalizes the response again locally, then
atomically stores the versioned result in `contracts.extracted_data` with an audit event. The
temporary Gemini file is deleted after success or failure. Repeating the request for the same
version/hash returns `cached: true`; set `refresh: true` only for an intentional paid re-extraction.

Configure `GEMINI_API_KEY`, with optional `GEMINI_MODEL`, `GEMINI_TIMEOUT_MS`, and
`GEMINI_FILE_POLL_INTERVAL_MS` values documented in `.env.example`. Extracted data is only a review
aid and never updates authoritative contract fields or provides legal interpretation automatically.

## Quality Checks

```powershell
npm.cmd run prisma:validate
npm.cmd run format:check
npm.cmd run typecheck
npm.cmd run build
npm.cmd test -- --runInBand
```

## Database Connection Convention

- `DATABASE_URL`: pooled Neon URL used by the running API through Prisma's PostgreSQL adapter.
- `DATABASE_TRANSACTION_MAX_WAIT_MS` / `DATABASE_TRANSACTION_TIMEOUT_MS`: maximum wait and execution time for atomic write transactions; defaults are 10s/15s for remote databases.
- `DIRECT_URL`: direct Neon URL used by Prisma CLI for migrations.
- Prefer `sslmode=verify-full` in both URLs so hostname and certificate verification remain explicit across future `pg` releases.
- Never commit `.env`, credentials, private keys, or provider secrets.

The migrations include custom PostgreSQL checks for positive version numbers, exactly one anchor target, exactly one final-artifact document target, non-negative counters/positions/confirmation values, and valid persisted EVM transaction/deployment metadata.

See `DEVELOPMENT_PROGRESS.md` for the staged implementation plan and current review gate.
