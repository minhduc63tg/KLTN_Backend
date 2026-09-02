# Backend Development Progress

This file tracks completed work, review checkpoints, and the next implementation stage.

## Architecture Baseline

- NestJS + TypeScript with modular/layered boundaries.
- Prisma ORM with Neon PostgreSQL.
- `DATABASE_URL` is the pooled runtime URL; `DIRECT_URL` is the direct migration URL.
- REST API prefix: `/api/v1`.
- Contract files belong to `contract_versions`; appendices store their own file metadata.
- `SIGNER` is not an account role.
- Blockchain stores only document-integrity anchors, never contract contents.

## Stage Status

| Stage | Scope                                                                                        | Status           |
| ----- | -------------------------------------------------------------------------------------------- | ---------------- |
| 1     | NestJS foundation, configuration, Prisma schema/migration, global validation/errors, Swagger | Completed        |
| 2     | Authentication, refresh-token sessions, users, roles/guards                                  | Ready for review |
| 3     | Partners, contracts, contract versions, appendices                                           | Pending          |
| 4     | Signers, guest OTP, signing authorization, file hashing                                      | Pending          |
| 5     | Hardhat/Solidity, Merkle service, individual anchoring, verification                         | Pending          |
| 6     | Fixed/adaptive batching, QR, AI, reminders, notifications, reports, audit/admin              | Pending          |
| 7     | Integration/E2E tests, Docker, CI, deployment hardening                                      | Pending          |

## Stage 1 Checklist

- [x] Inspect the implementation guide and empty workspace.
- [x] Define the staged delivery plan.
- [x] Scaffold the NestJS application.
- [x] Add validated environment configuration and Neon connection conventions.
- [x] Add Prisma models, relations, indexes, and database-level checks.
- [x] Add global validation, consistent HTTP errors, Swagger, and health endpoint.
- [x] Install dependencies and generate Prisma Client.
- [x] Run formatting, schema validation, typecheck, build, tests, and dependency audit.
- [x] Present Stage 1 review checkpoint.

## Decisions and Notes

- The workspace was empty and was not a Git repository when Stage 1 began.
- Node.js is `22.22.2`. Prisma 8 requires Node 24+, so Stage 1 uses supported Prisma 7.
- Nest CLI emits an engine warning because its generator dependency requests Node `22.22.3`, but the CLI build completed successfully on the current runtime. Upgrading Node to `22.22.3+` or Node 24 LTS will remove the warning.
- The initial SQL migration is generated and includes custom PostgreSQL `CHECK` constraints.
- The Stage 1 and Stage 2 migrations were successfully applied to Neon on 2026-09-02. Secrets remain local in `.env` and must never be committed.

## Stage 1 Verification

- Prisma schema validation: passed.
- Prisma Client generation: passed (`7.10.0`).
- Prettier check: passed.
- TypeScript strict typecheck: passed.
- NestJS production build: passed.
- Unit tests: 2 suites, 5 tests passed.
- Dependency audit: 0 known vulnerabilities.

## Stage 2 Checklist

- [x] Add registration and login with normalized lowercase email.
- [x] Hash passwords with Argon2id using OWASP-aligned parameters.
- [x] Issue short-lived access tokens and rotatable refresh tokens with separate secrets/audiences.
- [x] Store only SHA-256 refresh-token hashes in `user_sessions`.
- [x] Reject expired, revoked, mismatched, or previously rotated refresh tokens.
- [x] Implement current-session logout, logout-all, and password-change session revocation.
- [x] Add Passport JWT strategy and live session validation.
- [x] Add `JwtAuthGuard`, `RolesGuard`, `@Roles()`, and `@CurrentUser()`.
- [x] Add current-user profile endpoints and admin-only account list/read/role update endpoints.
- [x] Add an explicit first-admin bootstrap command that never resets an existing password.
- [x] Add and apply email/session hardening migration to Neon.
- [x] Run format, Prisma validation/generation, strict typecheck, build, unit tests, audit, and API smoke tests.

## Stage 2 API

- `POST /api/v1/auth/register`
- `POST /api/v1/auth/login`
- `POST /api/v1/auth/refresh`
- `POST /api/v1/auth/logout`
- `POST /api/v1/auth/logout-all`
- `POST /api/v1/auth/change-password`
- `GET /api/v1/users/me`
- `PATCH /api/v1/users/me`
- `GET /api/v1/users` (`ADMIN`)
- `GET /api/v1/users/:id` (`ADMIN`)
- `PATCH /api/v1/users/:id/role` (`ADMIN`)

## Stage 2 Verification

- Prisma schema validation and client generation: passed.
- Both migrations applied successfully to Neon.
- TypeScript production and admin-seed typechecks: passed.
- NestJS production build and actual process startup: passed.
- Unit tests: 6 suites, 16 tests passed.
- Live API smoke tests: health `200`, Swagger `200`, invalid login `401 INVALID_CREDENTIALS`.
- Dependency audit: 0 known vulnerabilities.
- Security regression tests caught and fixed password-hash response leakage and same-second refresh-token reuse.

## Next Review Gate

Review Stage 2 authentication/session behavior and Users APIs before implementing partners and contract management in Stage 3.
