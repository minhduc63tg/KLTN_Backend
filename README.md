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

The initial migration includes custom PostgreSQL checks for positive version numbers, exactly one anchor target, and non-negative counters/positions.

See `DEVELOPMENT_PROGRESS.md` for the staged implementation plan and current review gate.
