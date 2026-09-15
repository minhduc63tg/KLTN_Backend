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

## Authentication and First Administrator

Public authentication endpoints are available under `/api/v1/auth`. Refresh tokens are rotated and only their SHA-256 hashes are stored in `user_sessions`; passwords use Argon2id.

To create or promote the first administrator, set the three `ADMIN_BOOTSTRAP_*` values in `.env`, then explicitly run:

```powershell
npm.cmd run admin:seed
```

The command never resets the password of an existing account; it only promotes that account to `ADMIN`. Remove the bootstrap password from `.env` after the command succeeds.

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

After the final signer completes, the backend generates a canonical `SIGNED_PDF_V1`, hashes
and uploads it, and stores its immutable metadata. Owners can read or retry generation through:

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

The POST verification route accepts the candidate file as multipart field `file`. Stored raw
documents and final artifacts currently use Cloudinary public secure URLs; replace this with
authorized/signed delivery before production.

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
- `DIRECT_URL`: direct Neon URL used by Prisma CLI for migrations.
- Prefer `sslmode=verify-full` in both URLs so hostname and certificate verification remain explicit across future `pg` releases.
- Never commit `.env`, credentials, private keys, or provider secrets.

The migrations include custom PostgreSQL checks for positive version numbers, exactly one anchor target, exactly one final-artifact document target, non-negative counters/positions/confirmation values, and valid persisted EVM transaction/deployment metadata.

See `DEVELOPMENT_PROGRESS.md` for the staged implementation plan and current review gate.
