# Backend Development Progress

This file tracks completed work, review checkpoints, and the next implementation stage.

## 2026-11-12 - Certificate-based PAdES Signatures (internal demo CA)

- New documents (`DOCUMENT_SIGNATURE_FORMAT=PADES`) are signed per signer with PAdES baseline signatures using certificates issued by the internal demo CA; earlier documents stay on `LEGACY_EVIDENCE`. Each signature is an incremental update on the latest PDF revision, serialized by a per-document advisory lock in a READ COMMITTED transaction (decline takes the same lock). The last revision becomes the final artifact unchanged, so the anchored hash is the hash of the signed file.
- PAdES-B-T: RFC 3161 time-stamp from `TSA_URL` (DigiCert by default) with fallback to the internal demo TSA. Verification endpoints for uploaded final PDFs (owner, public QR, guest) now return `pdfSignatures` and fail `verified` when a signature is broken, untrusted or followed by later bytes.
- Signing layer: CSC-shaped `SigningProvider`; `LocalKeystoreProvider` (server-side PKCS#12, HKDF-derived passwords, HMAC SAD bound to hashes) and a `RemoteCAProvider` skeleton selected by `SIGNING_PROVIDER`. PDF preparation, CMS, TSA and anchoring do not depend on the provider.
- Migrations `20261111010000_signing_credentials` and `20261112010000_pades_signing` (both applied to the configured database by the owner). New scripts: `npm run pki:init`, `scripts/pades-spike.ts`.
- Validation: 50 suites / 482 backend tests and strict typecheck passed. Manual Adobe Acrobat Reader checks on the spike output: two sequential signatures valid with "Document has not been modified since this signature was applied", trusted after importing the demo root, tampered copy reported invalid, embedded time-stamps from DigiCert and the demo TSA recognized. End-to-end signing through the running API has not been exercised yet.
- Details and limits: README "Certificate-based PDF Signatures (PAdES)" and `../CHU_KY_SO_PADES.md`.

## 2026-11-08 - AI Contract Q&A (Chat)

- Added owner and registered-signer Q&A about one contract version or appendix: `GET/DELETE /ai/chat/thread` and `POST /ai/chat/messages`. Owners may ask about any version/appendix of their contract; signers only about the frozen signing version or a non-draft appendix they are assigned. Everyone else receives `404 AI_CHAT_DOCUMENT_NOT_FOUND`. Guests are intentionally excluded.
- Each question re-downloads the stored file, verifies its SHA-256, and sends it (inline up to 8 MiB, Files API above) with structured context (status, dates, signer names/roles/status, stored extraction) and the last 10 messages to Gemini. Output is JSON `{answer, found, citations[]}`, validated and sanitized server-side. The system prompt forbids legal advice and treats document text as untrusted data.
- Persistence: new `ai_conversations`/`ai_messages` tables (migration `20261108010000_ai_contract_chat`, one private thread per user and document, bound to the file hash; a changed hash starts a fresh thread). Audit events `AI_CHAT_MESSAGE_ASKED`/`AI_CHAT_THREAD_CLEARED` omit message content and `contractId`, so signer questions never appear in the owner's timeline.
- Limits: 2000-character questions, 200 messages per thread, per-user window and daily rate limits via `RequestThrottleService` (`AI_CHAT_RATE_LIMIT_COUNT`, `AI_CHAT_RATE_LIMIT_WINDOW_SECONDS`, `AI_CHAT_DAILY_LIMIT`), `GEMINI_CHAT_MODEL`, `GEMINI_CHAT_TIMEOUT_MS`. Archived documents are read-only.
- Validation: 44 suites / 459 backend tests and strict typecheck passed. **The migration has not been applied** to any database and no real Gemini call has been made; run `npm run prisma:migrate:deploy` and test manually with a real key.

## 2026-10-22 - Guest Final PDF Delivery and Scoped Receipt Access

- Kept signing-complete notification distinct from durable final-PDF-ready delivery. Artifact-created audit events queue deduplicated guest pickup emails only after artifact persistence; existing outbox leases/retries/idempotency remain in use.
- Added exact artifact/signer/email receipt references, single-use HMAC OTPs, persistent IP/email limits and ten-minute read-only scoped JWT sessions. Guests can retrieve canonical PDF bytes and stored/uploaded-file blockchain verification without normal account login or public QR publication. Downloads hash-check stored bytes before serving.
- Added owner-controlled historical/resend email queuing with 15-minute recipient cooldown. Applied two forward-only migrations for access records/historical rollout and the existing notification-type CHECK; no mass historical email sends or actual environment/mobile/chain deployment changes.
- Validation: 43 suites / 413 backend tests and production build passed. Real Prisma/event/outbox/OTP/JWT/Merkle smoke checks passed with temporary fixtures fully rolled back; mail/storage/chain were doubles, not external side effects.
- Configuration, API behavior, storage limits and manual browser/mailbox acceptance: `../GIAO_PDF_CUOI_CHO_GUEST.md`.

## 2026-10-22 - Stable Public QR and Explicit Revocation

- Added owner-scoped publication retrieval and idempotent QR issuance for contract versions, appendices and final PDFs. Viewing/re-downloading does not rotate codes; revocation and rotation are separate explicit operations with revision guards and transactional document row locks/audit writes.
- Preserved hash-only pre-upgrade links. Explicit owner upgrade adds a recoverable public identifier without invalidating the old alias; rotate/revoke invalidates both. Public identifiers never authorize private file download.
- Applied additive migration `20261022010000_stable_public_qr` and regenerated Prisma. No existing publication was rotated or revoked by the migration or checks; no environment/mobile/chain deployment changes.
- Validation: 41 suites / 384 backend tests, strict typecheck and production build passed. A real Prisma/database smoke test exercised reads, retries, legacy aliases, rotation, revocation, republication, ownership and stale revision rejection in one rolled-back fixture transaction. No emails, uploads or blockchain calls.
- API/rollout/manual browser checklist: `../QUAN_LY_QR_XAC_MINH.md`.

## 2026-10-21 - Local Hardhat Reset Isolation and Operations Filters

- Added `chain_instance_id` and scoped local reservations, nonce allocation, receipt monitoring and verification to Hardhat's actual run/reset identity. Same wallet/chain/address on a restarted node no longer imports old nonce reservations; public-chain nonce coordination remains wallet-wide.
- Fail closed when local metadata is unavailable or changes during preparation/broadcast. Never replay unidentified/pre-reset signed payloads on the new instance. Historical rows, hashes, proofs and signatures remain unchanged; owners explicitly request new anchors on the current run.
- Changed operations defaults to all records, fixed status-selection filter intent on web and clarified unidentified legacy confirmations/history. Current-run lists deliberately exclude unknown old history; the all-history view remains available.
- Applied additive migration `20261021040000_local_chain_instance_scope`, regenerated Prisma and verified read-only against the configured database/RPC: pending nonce 0 now gives next scoped nonce 0, not historical nonce 2. No chain transaction was prepared or broadcast by the diagnostic.
- Validation: 39 suites / 360 backend tests, strict typecheck, production build and Prisma validation passed. Includes run/reset isolation, fail-closed replay, current-instance verification and public-chain compatibility. Real browser/on-chain acceptance remains manual.
- See `../VAN_HANH_BLOCKCHAIN.md` for upgrade/recovery steps. No actual `.env`, mobile, smart contract or testnet deployment changes.

## 2026-10-21 - Blockchain Operational Reliability

- Added pre-broadcast signed transaction journaling, transaction-scoped PostgreSQL wallet locks and explicit nonce allocation shared across backend instances. Ambiguous broadcast replies remain submitted; no transaction is broadcast before durable persistence.
- Added conservative repeated missing checks, bounded identical-payload rebroadcast, mined same-nonce replacement discovery/history and canonical receipt-block verification. Recent confirmations are monitored for 24 hours by default; RPC failures are not automatically classified as reorgs.
- Added JWT/ADMIN-only operational list/search/filter, audited check/same-hash rebroadcast endpoints and corresponding web screen. Single-RPC release recovery is limited to explicit owner-approved Hardhat local recovery; public-chain evidence cannot be unlocked this way.
- Applied additive migration `20261021030000_blockchain_operational_reliability` and regenerated Prisma. A real database check verified new columns and cross-connection advisory-lock exclusion/release, without changing application rows or broadcasting chain transactions.
- Configuration, rollout, operator instructions and remaining limits: `../VAN_HANH_BLOCKCHAIN.md`. No mobile, smart contract, deployment, actual `.env` or testnet changes.
- Validation: 38 suites / 346 backend tests; strict typecheck, production build and Prisma validation. Real read-only operations queries and cross-connection DB locks passed; no live blockchain transactions were sent for verification.

## 2026-10-21 - Remove the Unused Legacy Reminder Queue

- Removed `Reminder`, `Contract.reminders` and `ReminderType` from Prisma schema and regenerated the client. Kept `Notification`, its web/API reminder flows and `ReminderStatus` (`reminder_status`) unchanged.
- Applied forward-only migration `20261021020000_remove_legacy_reminders` to the configured database. The migration locks and requires the legacy table to be empty, uses a transaction and never uses cascading drops; historical migrations are untouched.
- Exercised the migration against isolated temporary PostgreSQL objects: an empty table is removed; populated tables and dependent views block removal without discarding records. All temporary test objects were rolled back.
- Post-deployment checks confirmed removal of the old table/type and preservation of both existing notifications, the notification delivery enum and signer cooldown column. No emails, uploads, blockchain calls or other document mutations were triggered.
- Validation: 35 suites / 306 tests, strict backend typecheck, production build and Prisma validation passed.

## 2026-10-21 - Signing Reminders, Notifications and Password Recovery

- Validation: 34 suites / 299 tests passed; strict typecheck, production build and Prisma validation passed. Module-level HTTP tests use the real JWT guard; no external emails are sent by tests.
- Added owner-scoped manual signing reminders and automatic reminders after 24h without progress, sharing a persistent 24h signer cooldown. Guest invitations/OTPs are not replaced.
- Added account-scoped notification inbox/read APIs and a durable email outbox for signing completion and expiry. Audit-event receipts, recipient deduplication, delivery leases, paced provider submissions and bounded idempotent retries survive restarts.
- Added generic public password-recovery requests, persistent email/IP throttles, hashed 15-minute single-use tokens, credential-version checks and atomic reset/session revocation. No automatic login or plaintext recovery-token persistence.
- Applied migration `20261021010000_notifications_password_reset`; regenerated Prisma Client. A real PostgreSQL smoke check verified reminder scopes/cooldowns, event dedupe, expiry, inbox ownership/read state and password reset/session revocation using disposable fixtures in one rolled-back transaction; no emails/uploads/chain calls.
- Web integration and acceptance checklist: `../NHAC_KY_THONG_BAO_QUEN_MAT_KHAU.md`. Live mailbox/browser acceptance is still manual; actual `.env`, mobile and blockchain deployment are unchanged.

## 2026-10-21 - Document Lifecycle Authentication Dependency Fix

- Registered Passport's JWT options and the JWT guard within `DocumentLifecycleModule`, fixing startup failure when resolving `AuthModuleOptions`.
- Added a feature-module dependency graph regression test and HTTP tests using the real guard with a test-only JWT strategy. Anonymous and invalid-token requests remain blocked; authenticated requests preserve identity and cancellation validation.
- Verification: all 28 backend suites / 228 tests passed; strict typecheck and production build passed. No database migration, environment change or blockchain deployment is required.

## 2026-10-19 — Signing Decisions and Document Lifecycle

- Added authenticated/scoped-guest declines and owner cancellation of incomplete signing requests with shared reasons, retained signatures and transactional audit logs.
- Added independent archive/restore flags, working/archive/all list scopes, immutable archived draft guards, and prevention of archiving open signing workflows.
- Added Vietnam-date effective/expiry reconciliation, restart catch-up and expiry checks in signing/OTP paths. Appendix validity/expiry follows its parent; signing requires a fully signed non-expired parent.
- Applied additive migration `20261019020000_document_lifecycle` and regenerated Prisma client. No mobile, Amoy environment or smart-contract changes.
- Domain and manual verification guide: `../NGHIEP_VU_VONG_DOI_HO_SO.md`.

## 2026-10-19 — Amoy Preparation and Historical Anchor Recovery

- Polygon Amoy (80002) is now live: `ContractRegistry` deployed at `0xf394e6c954e745315d3f3c5d2ce72126f6abd12d` (deployment block 51527899) and the backend `.env` points to it. Guarded Hardhat deployment/readiness scripts remain. End-to-end anchoring/verification on Amoy is not yet recorded as tested.
- Reservations now save network/registry/executor identity before broadcast. Duplicate checks and latest/verification lookups are scoped to the active chain/registry, retaining historical anchors on older networks.
- Reconciliation excludes other deployments, pages event-log queries, and releases dropped transactions only after timeout and successful receipt/transaction checks. RPC errors remain retryable.
- Owner-only `POST /blockchain/anchors/:id/release-missing` permits explicit recovery of disappeared confirmed transactions without deleting historical transaction/proof/confirmation metadata or sending a transaction itself.
- Verification distinguishes missing transactions, wrong networks, reverted transactions, insufficient confirmations and inconsistent evidence. An unavailable on-chain root is nullable, not an alleged hash mismatch; public QR uses the same result metadata.
- Added regression coverage and a Vietnamese setup/runbook at `../HUONG_DAN_POLYGON_AMOY.md`. No new database migration or signed-document changes are required for this patch.
- Verification: backend 25 suites / 184 tests; frontend 64 files / 192 tests; smart-contract 5 tests on a simulated chain; typechecks/builds and frontend lint passed. Live Amoy end-to-end verification remains pending wallet/funding/deployment.

## 2026-10-19 — Final PDF Upload Verification and Public QR

- Added owner-only `POST /qr/final-artifact/:id`, requiring a confirmed final-artifact anchor for either a Contract or Appendix.
- Extended `PublicVerification` with a unique optional final-artifact relation and an exactly-one-target SQL constraint. Migration: `20261019010000_public_final_artifact_verification`; existing source codes remain valid.
- Public verification resolves the final-PDF hash and proof through `finalArtifactId`; source and final-PDF codes rotate independently.
- Public final-PDF uploads accept PDFs up to 50 MiB; source codes retain their 20 MiB PDF/PNG/JPEG policy. Authenticated final-PDF verification validates PDF bytes as well.
- Public responses contain only document metadata and integrity results, without file URLs, signer data, or internal identifiers.
- Verification: backend typecheck and 25 suites / 165 tests passed, including actual two-leaf Merkle verification of canonical, original-source, and modified PDFs.
- The frontend now provides final-PDF upload verification and dedicated public QR publication; older roadmap entries describing these as unavailable are superseded by this entry.

## Architecture Baseline

- NestJS + TypeScript with modular/layered boundaries.
- Prisma ORM with Neon PostgreSQL.
- `DATABASE_URL` is the pooled runtime URL; `DIRECT_URL` is the direct migration URL.
- REST API prefix: `/api/v1`.
- Contract files belong to `contract_versions`; appendices store their own file metadata.
- `SIGNER` is not an account role.
- Blockchain stores only document-integrity anchors, never contract contents.

## Stage Status

| Stage | Scope                                                                                        | Status      |
| ----- | -------------------------------------------------------------------------------------------- | ----------- |
| 1     | NestJS foundation, configuration, Prisma schema/migration, global validation/errors, Swagger | Completed   |
| 2     | Authentication, refresh-token sessions, users, roles/guards                                  | Completed   |
| 3     | Partners, contracts, contract versions, appendices                                           | Completed   |
| 4     | Signers, guest OTP, signing authorization, file hashing                                      | Completed   |
| 5     | Frozen version, Merkle proof, individual anchoring, verification, public QR                  | Completed   |
| 6     | Integrity hardening, fixed/adaptive batching, AI, reminders, reports, audit/admin            | In progress |
| 7     | Integration/E2E tests, Docker, CI, deployment hardening                                      | Pending     |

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

## Stage 3 Checklist

- [x] Add owned Partner CRUD with pagination, search, normalized email, and conflict handling.
- [x] Add owned Contract CRUD with pagination and filters.
- [x] Validate that selected partners belong to the contract creator.
- [x] Keep contract code immutable and normalize it to uppercase.
- [x] Enforce effective/expiry date ordering in both application and PostgreSQL.
- [x] Limit contract update/delete and version creation to `DRAFT` contracts.
- [x] Allocate contract version numbers server-side in a serializable transaction with retries.
- [x] Validate one canonical `0x`-prefixed lowercase SHA-256 representation.
- [x] Add Appendix CRUD with file metadata directly on `appendices`.
- [x] Confirm that no appendix version table/model/module was introduced.
- [x] Add/apply database constraints for normalized identifiers, dates, and hashes.
- [x] Add unit tests, production build/startup checks, authentication smoke tests, and dependency audit.

## Stage 3 API

- `POST /api/v1/partners`
- `GET /api/v1/partners`
- `GET /api/v1/partners/:id`
- `PATCH /api/v1/partners/:id`
- `DELETE /api/v1/partners/:id`
- `POST /api/v1/contracts`
- `GET /api/v1/contracts`
- `GET /api/v1/contracts/:id`
- `PATCH /api/v1/contracts/:id`
- `DELETE /api/v1/contracts/:id`
- `POST /api/v1/contracts/:id/versions`
- `GET /api/v1/contracts/:id/versions`
- `GET /api/v1/contracts/:id/versions/:versionId`
- `POST /api/v1/contracts/:contractId/appendices`
- `GET /api/v1/contracts/:contractId/appendices`
- `GET /api/v1/appendices/:id`
- `PATCH /api/v1/appendices/:id`
- `DELETE /api/v1/appendices/:id`

## Stage 3 Verification

- Contract-domain hardening migration applied successfully to Neon.
- TypeScript production and seed typechecks: passed.
- NestJS production build and actual process startup: passed.
- Unit tests: 9 suites, 24 tests passed.
- Live smoke tests: health `200`; all new protected domains return `401` without a token.
- Ownership and draft-state rules have dedicated service tests.

## Stage 4 Checklist

- [x] Add contract-level and appendix-level signer management for document owners.
- [x] Automatically link a signer to an existing account by normalized email; keep guests accountless.
- [x] Return opaque guest invitations once and persist only SHA-256 invitation hashes.
- [x] Add invitation expiry/renewal plus per-document case-insensitive signer uniqueness constraints.
- [x] Add six-digit cryptographically generated OTP challenges with keyed hashes, expiry, resend cooldown, maximum attempts, and single-use invalidation.
- [x] Prevent plaintext OTP logging/storage and forbid development OTP exposure in production.
- [x] Issue a short-lived guest JWT with an exact signer/contract/appendix scope instead of a normal user access token.
- [x] Authorize registered signing through the exact `CONTRACT_SIGNERS.user_id` row, independent of account role.
- [x] Atomically advance contract status from `PENDING_SIGNATURE` to `PARTIALLY_SIGNED`/`SIGNED` and appendix status to `SIGNED`.
- [x] Lock documents for signing only after required signer/file preconditions are met.
- [x] Store only an external signature-image URL and signed timestamp in PostgreSQL.
- [x] Add authenticated multipart hashing for PDF, PNG, and JPEG files (20 MiB maximum) using canonical `0x`-prefixed lowercase SHA-256.
- [x] Add/apply signer-security constraints and indexes to Neon PostgreSQL.
- [x] Run schema validation/generation, strict typecheck, build, unit tests, and a complete live API smoke flow.

## Stage 4 API

- `POST /api/v1/contracts/:contractId/signers`
- `GET /api/v1/contracts/:contractId/signers`
- `POST /api/v1/contracts/:contractId/signing/start` with body `{ "versionId": "<uuid>" }`
- `POST /api/v1/appendices/:appendixId/signers`
- `GET /api/v1/appendices/:appendixId/signers`
- `POST /api/v1/appendices/:appendixId/signing/start`
- `GET /api/v1/signers/me`
- `POST /api/v1/signers/:id/invitation`
- `POST /api/v1/signers/:id/sign`
- `DELETE /api/v1/signers/:id`
- `POST /api/v1/guest-signing/otp/request`
- `POST /api/v1/guest-signing/otp/verify`
- `POST /api/v1/guest-signing/signers/:id/sign`
- `POST /api/v1/hashing/file`

## Stage 4 Security and Runtime Notes

- OTP and guest-JWT keys are independently domain-separated from `JWT_REFRESH_SECRET`; no new hard-coded secret was introduced.
- `OTP_EXPOSE_IN_RESPONSE=false` is the safe default. Until the notification provider is implemented, set it to `true` only in local development for Postman; environment validation rejects this setting in production.
- Requesting a new OTP replaces the old challenge. Successful verification invalidates both the OTP and invitation before issuing the short-lived signing token.
- Signature images and documents remain external file references; the hashing endpoint uses in-memory upload only and does not persist file bytes.

## Stage 4 Verification

- Prisma schema validation and Prisma Client generation: passed (`7.10.0`).
- Signer-security migration applied successfully to Neon; all 4 migrations are applied.
- TypeScript production and seed typechecks: passed.
- NestJS production build and actual startup: passed.
- Unit tests: 11 suites, 32 tests passed.
- Live Neon-backed smoke flow passed: file hash → registered signer → `PARTIALLY_SIGNED` → guest OTP/token → guest signature → `SIGNED`.
- Temporary smoke accounts, sessions, contract, versions, and signers were removed after verification.
- Dependency audit: 0 known vulnerabilities.
- Contract and Appendix Stage 4 signing scenarios are preserved in the current Stage 5 Postman collection.

## Stage 4 Review Gate

Stage 4 was accepted and Stage 5 implementation continued with frozen signing versions, blockchain
anchoring, verification, and public QR access.

## Stage 5 Foundation: Frozen Signing Version

- [x] Require the owner to select an explicit contract version when opening signing.
- [x] Verify that the selected version belongs to the owned contract.
- [x] Persist `contracts.signing_version_id` atomically with the transition to `PENDING_SIGNATURE`.
- [x] Prevent concurrent signing-start requests from replacing the frozen version.
- [x] Expose `signingVersionId` in contract responses and Swagger.
- [x] Reject registered and guest signing authorization if a legacy signing contract has no frozen version.
- [x] Backfill eligible legacy signing contracts to their latest existing version.
- [x] Add PostgreSQL FK, uniqueness, and signing-state constraints.
- [x] Apply migration `20260912010000_freeze_contract_signing_version` to Neon.

### Frozen Signing Version Verification

- Prisma schema format, validation, and client generation: passed (`7.10.0`).
- Neon preflight found no signing-state contract without a version.
- Migration applied successfully; all 7 migrations are current.
- TypeScript production and seed typechecks: passed.
- NestJS production build: passed.
- Unit tests: 11 suites, 39 tests passed.

## Stage 5 Foundation: Directional Merkle Proofs

- [x] Preserve the SHA-256 hex-concatenation v1 root algorithm used by existing confirmed anchors.
- [x] Normalize every leaf, sibling, and root to a canonical `0x`-prefixed SHA-256 value.
- [x] Store every proof step as `{ hash, position: "left" | "right" }`.
- [x] Propagate upper-level sibling proofs to every leaf in each subtree.
- [x] Duplicate the final node deterministically when a tree level has an odd node count.
- [x] Add local `verifyProof()` verification with malformed/tampered proof rejection.
- [x] Add compatibility coverage with a stable v1 Merkle root test vector.
- [x] Add a guarded data migration for legacy one/two-item proofs.

### Directional Merkle Proof Verification

- Empty and malformed hash validation: passed.
- Single-leaf proof: passed.
- Even four-leaf proof and direction vectors: passed for every leaf.
- Odd three/five-leaf proof: passed for every leaf.
- Tampered leaf, sibling, direction, and root rejection: passed.
- Migration `20260912020000_directional_merkle_proofs` applied successfully; all 8 migrations are current.
- Confirmed legacy anchor items verified after migration: 2/2.
- TypeScript typecheck and NestJS build: passed.
- Unit tests: 12 suites, 45 tests passed.

## Stage 5 Foundation: Frozen-Version Individual Anchoring

- [x] Protect the blockchain anchor endpoint with JWT authentication.
- [x] Accept only an owned `contractId`; never accept a client-provided version ID or leaf hash.
- [x] Require the contract to be fully signed or in a later finalized lifecycle state.
- [x] Resolve the exact `contracts.signing_version_id` relation and use its persisted `file_hash`.
- [x] Atomically reserve one `INDIVIDUAL` batch and its anchor item in a serializable transaction.
- [x] Prevent duplicate pending, submitted, or confirmed anchors for the frozen version.
- [x] Persist `PENDING` → `SUBMITTED` → `CONFIRMED`/`FAILED` transitions.
- [x] Keep a successfully broadcast batch as `SUBMITTED` when confirmation persistence fails so it can be reconciled without resubmission.
- [x] Serialize blockchain `bigint` fields as strings in the API response.

## Stage 5 Anchor API

- `POST /api/v1/blockchain/anchor`
- Bearer token: required.
- Body: `{ "contractId": "<owned-contract-uuid>" }`.

### Frozen-Version Anchor Verification

- Owned frozen signing-version hash selection: passed.
- Non-owner, incomplete signing, missing frozen version, and duplicate anchor rejection: passed.
- Blockchain failure status handling: passed.
- On-chain success/database confirmation failure remains reconcilable: passed.
- TypeScript typecheck and NestJS build: passed.
- Unit tests: 13 suites, 52 tests passed.

## Stage 5 Foundation: Blockchain Contract-Version Verification

- [x] Add authenticated `GET /api/v1/blockchain/verify/contract-version/:id`.
- [x] Restrict verification to a version that is both owned by the caller and frozen by `contracts.signing_version_id`.
- [x] Load only a confirmed AnchorItem and its persisted directional Merkle proof.
- [x] Compare the frozen version file hash with the anchored leaf and verify Merkle inclusion locally.
- [x] Resolve the on-chain batch ID from the stored transaction receipt and `BatchAnchored` event.
- [x] Read `ContractRegistry.getBatch(batchId)` and cross-check its root, timestamp, and executor with the event.
- [x] Return an explicit verification result with independent database, proof, transaction, and on-chain root checks.
- [x] Return `verified: false` for integrity mismatches while reporting RPC failures separately as service-unavailable errors.

### Contract-Version Verification Checks

- Valid frozen version, local proof, transaction event, and contract root: passed.
- Non-owner/non-frozen version and missing confirmed anchor rejection: passed.
- Malformed proof, missing event, and mismatched on-chain root detection: passed.
- Blockchain RPC failure separation: passed.
- Receipt event parsing and `getBatch` event/storage cross-check: passed.
- TypeScript typecheck and NestJS build: passed.
- Unit tests: 15 suites, 63 tests passed.
- No database migration was required because the on-chain batch ID is recovered from the existing `tx_hash` receipt.

## Stage 5 Foundation: Uploaded-File Verification and Appendix Anchoring

- [x] Add authenticated multipart verification for an uploaded contract document.
- [x] Enforce the existing 20 MiB PDF/PNG/JPEG content validation before database access.
- [x] Hash the uploaded bytes server-side and verify that hash through the stored Merkle proof.
- [x] Report the uploaded-file/version comparison separately from the database/anchor comparison.
- [x] Return `verified: false` for modified document bytes without treating integrity failure as a server error.
- [x] Add authenticated individual anchoring for an owned signed Appendix.
- [x] Resolve the Appendix hash from PostgreSQL; never accept an Appendix leaf hash from the client.
- [x] Prevent anchoring an unsigned, non-owned, pending/submitted, or already confirmed Appendix.
- [x] Reuse the same serializable reservation and blockchain submission status handling as contract versions.
- [x] Extend anchor responses with an explicit `targetType`, `contractVersionId`, and `appendixId`.

## Stage 5 Uploaded-File and Appendix APIs

- `POST /api/v1/blockchain/verify/contract-version/:id/file`
  - Bearer token and `multipart/form-data` required.
  - File field: `file`.
- `POST /api/v1/blockchain/anchor/appendix`
  - Bearer token required.
  - Body: `{ "appendixId": "<owned-signed-appendix-uuid>" }`.

### Uploaded-File and Appendix Anchor Verification

- Matching uploaded bytes produce a fully verified result: passed.
- Modified uploaded bytes produce `verified: false`: passed.
- Unsupported document contents are rejected before database access: passed.
- Owned signed Appendix hash selection and anchoring: passed.
- Non-owner, unsigned, and duplicate Appendix anchor rejection: passed.
- TypeScript typecheck and NestJS build: passed.
- Unit tests: 15 suites, 70 tests passed.
- No database migration was required.

## Stage 5 Foundation: Appendix Verification

- [x] Add authenticated stored-hash verification for an owned Appendix.
- [x] Add authenticated multipart verification for uploaded Appendix bytes.
- [x] Restrict Appendix lookup through the caller-owned contract relation.
- [x] Load only a confirmed Appendix AnchorItem and its directional Merkle proof.
- [x] Compare the persisted Appendix hash with the anchored leaf and verify Merkle inclusion locally.
- [x] Cross-check the transaction receipt, `BatchAnchored` event, and `ContractRegistry.getBatch()` root.
- [x] Share the anchor-integrity verification core with frozen contract versions while keeping target-specific response fields.
- [x] Return `verified: false` for modified files and integrity mismatches, while preserving service-unavailable errors for RPC failures.

## Stage 5 Appendix Verification APIs

- `GET /api/v1/blockchain/verify/appendix/:id`
  - Bearer token required.
  - Verifies the stored Appendix hash against its confirmed anchor.
- `POST /api/v1/blockchain/verify/appendix/:id/file`
  - Bearer token and `multipart/form-data` required.
  - File field: `file`; PDF/PNG/JPEG up to 20 MiB.

### Appendix Verification Checks

- Valid owned Appendix, local proof, transaction event, and contract root: passed.
- Matching uploaded bytes produce a fully verified result: passed.
- Modified uploaded bytes produce `verified: false`: passed.
- Non-owner Appendix and missing confirmed anchor rejection: passed.
- TypeScript typecheck and NestJS build: passed.
- Unit tests: 15 suites, 75 tests passed, including 15 verification-service tests.
- No database migration was required.

## Stage 5 Foundation: Public Verification and QR Access

- [x] Add a dedicated `qr` module with authenticated publication endpoints and public verification endpoints.
- [x] Generate 256-bit opaque Base64URL verification codes and persist only their SHA-256 hashes.
- [x] Issue codes only for an owned frozen Contract Version or owned Appendix with a confirmed anchor.
- [x] Upsert by target so explicitly issuing a new code rotates and invalidates the previous QR code.
- [x] Keep the public response free of internal UUIDs, file URLs, signer data, and account information.
- [x] Reuse the shared Merkle proof, transaction receipt, event, and smart-contract root verification core.
- [x] Support public uploaded-file verification with the existing PDF/PNG/JPEG and 20 MiB restrictions.
- [x] Return the same not-found result for malformed and unknown codes to avoid a code-validity oracle.
- [x] Add PostgreSQL uniqueness, FK, target-XOR, and lowercase SHA-256 constraints.

## Stage 5 Public Verification APIs

- `POST /api/v1/qr/contract-version/:id`
  - Bearer token required.
  - Issues or rotates the public code for an owned anchored frozen version.
- `POST /api/v1/qr/appendix/:id`
  - Bearer token required.
  - Issues or rotates the public code for an owned anchored Appendix.
- `GET /api/v1/public/verification/:code`
  - No authentication required.
  - Verifies the published document metadata and blockchain anchor.
- `POST /api/v1/public/verification/:code/file`
  - No authentication required; `multipart/form-data` field `file`.
  - Hashes uploaded bytes and verifies them against the published document and blockchain anchor.

### Public Verification and QR Notes

- The issue response contains `verificationCode` once and a relative `verificationPath` for the frontend to prefix with its public origin and encode as a QR code.
- Issuing again rotates the code; previously printed or shared QR codes stop resolving.
- Public metadata is limited to target type, contract/document codes, title, version number, hashes, transaction data, and independent integrity checks.

### Public Verification Validation

- Prisma format, validation, and client generation: passed (`7.10.0`).
- Migration `20260912030000_public_verification_codes` applied successfully to Neon; all 9 migrations are current.
- Opaque-code hashing, ownership/anchor publication rules, rotation upsert, public metadata mapping, file hashing, and uniform not-found behavior: passed.
- TypeScript production and seed typechecks: passed.
- NestJS production build: passed.
- NestJS runtime startup, PostgreSQL connection, QR route registration, and `/api/v1/health` smoke test: passed.
- Added the missing `PassportModule` wiring to `BlockchainModule` discovered by the runtime smoke test.
- Unit tests: 16 suites, 82 tests passed.
- Renamed the Postman artifact to `POSTMAN_STAGE_5.postman_collection.json` and updated it for registration OTP, multipart version/signature uploads, frozen-version anchoring, Appendix anchoring, authenticated verification, and public QR verification.

## Current System Snapshot — 2026-09-15

The backend currently supports a complete academic MVP flow:

```text
Registration and email OTP
  -> authenticated session
  -> Partner and Contract CRUD
  -> upload and hash Contract Versions
  -> select and freeze the signing version
  -> registered/guest signing with immutable signer evidence
  -> generate and hash the canonical final signed PDF
  -> anchor the source document and final artifact in one Merkle batch
  -> authenticated or public file verification
  -> frontend QR publication and verification
```

### Implemented Capabilities

- NestJS application foundation, strict validation, consistent HTTP errors, Swagger, and health API.
- Neon PostgreSQL integration through Prisma with twelve applied migrations.
- Registration OTP delivery, login, refresh-token rotation, session revocation, profile, avatar, and admin role management.
- Owned Partner, Contract, Contract Version, and Appendix workflows with pagination and state rules.
- Server-side multipart upload and SHA-256 hashing for Contract Versions and Appendices.
- Contract/Appendix signer management, guest invitations, guest OTP, scoped guest JWT, and registered-account signing.
- Multipart PNG/JPEG signature capture with explicit consent and immutable evidence containing source-document hash, signature-image hash, authorization method, consent/signing times, request context, and audit event.
- Canonical `SIGNED_PDF_V1` generation after the last signer, including source pages, a signing summary, signature pages, and an embedded evidence manifest.
- Server-side rehashing of stored source/signature bytes before finalization and immutable Cloudinary raw storage of the final PDF.
- Explicit frozen Contract Version selection before contract signing starts.
- Directional Merkle proofs with local proof verification.
- Individual anchoring for frozen Contract Versions and signed Appendices; each new batch includes both the source-document leaf and canonical final-artifact leaf.
- Owner APIs to generate/read final artifacts and verify either the stored final hash or uploaded final PDF bytes.
- Database, proof, transaction receipt, event, and `ContractRegistry.getBatch()` cross-checks.
- Authenticated and public uploaded-file verification.
- Rotatable public verification codes and frontend QR integration.
- Asynchronous blockchain submission: return `202 SUBMITTED` immediately after persisting the broadcast transaction hash and deployment identity.
- Leased background reconciliation with confirmation-depth tracking, exponential retry, restart recovery, and terminal integrity/revert detection.
- Owner-scoped anchor-status API and frontend polling until `CONFIRMED` or `FAILED`.
- Owner-triggered Gemini extraction for managed PDF/PNG/JPEG Contract Versions with source rehashing, strict structured-output validation, version/hash-aware caching, atomic audit logging, and temporary provider-file cleanup.
- `POSTMAN_STAGE_6_3.postman_collection.json` covering signing, asynchronous anchoring, status polling, verification, and AI extraction.
- Current automated baseline: strict typecheck/build passed; 21 test suites and 113 tests passed.

### Known Integrity and Production Gaps

These are tracked work, not completed functionality:

- Contract Version and Appendix files currently use Cloudinary `raw` delivery and public secure URLs. Private/authenticated document delivery is still pending.
- Canonical final PDFs are also currently exposed through Cloudinary public secure URLs; authorized/signed delivery is required before production.
- Legacy Contract Version/Appendix rows created before migration `20260914010000_document_storage_hardening` can have a null `filePublicId`, so automatic storage cleanup applies only to newly uploaded files.
- Legacy signatures created before migration `20260915010000_final_signed_artifacts` have no immutable evidence and cannot be converted automatically into a trustworthy canonical final artifact.
- Automatic finalization is best-effort after the final signing transaction; the owner retry endpoint is available, but a durable retry/reconciliation worker is still pending.
- A rare database outage after a successful broadcast can still outlast the three immediate persistence attempts; eliminating that cross-system gap requires a durable signed-transaction/outbox design.
- `NonceManager` coordinates submissions only inside one API process. Multi-instance deployment still needs a distributed wallet/nonce allocator or a dedicated transaction broadcaster.
- Reconciliation handles pending receipts, RPC errors, restarts, confirmation depth, reverted transactions, and event/storage mismatches. Dropped/replaced transactions and post-confirmation reorg audits still need an explicit policy.
- Historical verification currently assumes one configured RPC can serve each stored `chainId`; multi-network operation needs a provider registry keyed by network/deployment.
- Only the `INDIVIDUAL` strategy is implemented; fixed and adaptive batching remain pending.
- Reminder delivery and notifications are not implemented. Contract-scoped audit queries and the owner timeline API are implemented; broader operational/admin audit queries remain pending.
- Contract/Appendix lifecycle operations for active, expiry, cancellation, archival, decline, and signing order are incomplete.
- Password recovery, OTP resend, global rate limiting, private file delivery, malware scanning, and retention/cleanup policies are incomplete.
- The health endpoint checks only the API process, not PostgreSQL, blockchain RPC, email, or storage readiness.
- Integration/E2E coverage, Docker, CI/CD, observability, backup/restore, and deployment runbooks remain pending.
- AI extraction currently runs synchronously in the request process; production still needs quota/rate limits, usage/cost metrics, retry-job handling, and an explicit human apply workflow. The frontend review-only panel is implemented.

## Stage 6 Roadmap — Planned Order

### 6.1 Document Integrity and Storage Hardening

- [x] Split Cloudinary upload policies for avatars, signatures, and raw documents.
- [ ] Store documents privately or through authorized/signed delivery instead of exposing permanent public URLs.
- [x] Convert Appendix create/update to multipart upload and server-side hashing.
- [x] Add cleanup/compensation for failed Contract Version, Appendix, and signature writes; remove replaced/deleted Appendix raw files when a `filePublicId` is available.
- [ ] Extend storage compensation to failed avatar writes and define a retry/reconciliation policy for best-effort Cloudinary deletion failures.
- [x] Define a canonical final signed artifact and generate a final signed PDF after all required signers complete.
- [x] Persist and anchor the final signed artifact hash while preserving the frozen source version hash.
- [x] Record signer evidence: document hash, authorization method, consent timestamp, IP/user-agent, and immutable audit metadata.
- [ ] Add a durable final-artifact generation retry/reconciliation worker and an operational query for failed automatic finalization.

### 6.2 Reliable Blockchain Operations

- [x] Persist `txHash` immediately after transaction broadcast and return `202 SUBMITTED` without waiting for mining.
- [x] Add chain/network/deployment, wallet nonce, receipt, on-chain batch ID, and confirmation-depth fields to `AnchorBatch`.
- [x] Add a leased background monitor that reconciles `SUBMITTED` batches after RPC timeouts or application restarts.
- [x] Add idempotent persistence retry, worker claim leases, exponential retry, and single-process wallet nonce coordination.
- [ ] Add distributed nonce coordination, dropped/replaced transaction recovery, and post-confirmation reorg auditing for multi-instance production.
- [ ] Add explorer URL metadata without making the frontend depend directly on blockchain RPC.
- [ ] Implement Fixed Batch behind an anchoring-strategy interface.
- [ ] Implement Adaptive Batch only after Fixed Batch metrics and behavior are stable.

### 6.3 Product Completion

- [ ] Implement contract/Appendix lifecycle transitions, signer decline, required/optional signers, and signing order if required by product scope.
- [ ] Implement reminders, notification delivery, retry tracking, and scheduled expiry processing.
- [x] Integrate Gemini through a dedicated provider and validate extracted structured JSON before saving it to `contracts.extracted_data`.
- [ ] Add an explicit human review/apply workflow; AI output must never update authoritative contract fields automatically.
- [x] Implement owner-scoped contract audit-log queries and the frontend contract timeline.
- [ ] Implement reports and broader operational/admin audit endpoints.
- [ ] Add forgot/reset password and registration OTP resend flows.

### 6.4 Production Hardening

- [ ] Add rate limiting for authentication, OTP, upload, anchor, and public verification routes.
- [ ] Add readiness checks, structured logging, metrics, alerting, and sensitive-data redaction.
- [ ] Add integration and E2E tests across API, Neon, storage, email, and blockchain.
- [ ] Add Docker images, CI quality gates, automated migration deployment, secret management, and backup/restore documentation.
- [ ] Run dependency, API security, smart-contract security, and load/gas reviews before a public deployment.

## Current Review Gate

The Stage 6.3 backend and frontend review-only integration are complete. Three managed demo PDFs
are available through the idempotent `demo:seed` workflow. The immediate review gate is a real
Gemini extraction from the Contract Version detail page, followed by inspection of cache/refresh,
warnings, source hash, and stored `contracts.extracted_data`. Polygon Amoy acceptance and private
document delivery remain parallel production-hardening items.

## Stage 6.1 Slice 1 — Cloudinary and Appendix Upload Hardening

- [x] Upload avatars as transformed images, signatures as untransformed images, and Contract Version/Appendix bytes as Cloudinary `raw` resources.
- [x] Persist Cloudinary `public_id` for new Contract Versions and Appendices so raw resources can be deleted by the correct resource type.
- [x] Accept Appendix create and update as `multipart/form-data`; the client no longer supplies trusted `fileUrl` or `fileHash` values.
- [x] Validate PDF/PNG/JPEG bytes and the 20 MiB request limit, then compute canonical SHA-256 on the server before persistence.
- [x] Support metadata-only Appendix updates and atomic replacement of file URL/hash/public ID when a new file is supplied.
- [x] Add best-effort compensation for failed database writes and cleanup of replaced/deleted Appendix resources and failed signature uploads.
- [x] Align Contract Version and Appendix frontend forms/API adapters with multipart upload.
- [x] Update the Stage 5 Postman collection Appendix-create request to use form-data.

### Validation — 2026-09-14

- Prisma schema validation and client generation passed with Prisma 7.10.0.
- Migration `20260914010000_document_storage_hardening` was applied successfully to Neon; all 10 migrations are current.
- Backend typecheck and production build passed.
- Backend unit tests: 16 suites, 83 tests passed.
- Frontend lint, typecheck, production build, and unit tests passed; 48 files and 147 tests passed.
- Manual Cloudinary upload/download/replacement/delete acceptance remains open and requires configured provider credentials.

## Stage 6.1 Slice 2 — Canonical Final Signed Artifact and Evidence

- [x] Require a PNG/JPEG signature upload and explicit `consent=true` for registered and guest signing.
- [x] Hash the signature image on the server and persist one immutable `SigningEvidence` row in the same serializable transaction that marks the signer as signed.
- [x] Bind evidence to the frozen Contract Version or Appendix hash and record account-session/guest-OTP authorization, consent/signing times, IP, user-agent, and an audit event.
- [x] Re-download and rehash the managed source/signature resources before final PDF generation.
- [x] Generate canonical `SIGNED_PDF_V1` bytes with source pages, a summary, per-signer evidence pages, visible signatures, and an embedded deterministic evidence manifest.
- [x] Keep raw IP/user-agent out of the PDF attachment; the manifest contains their request-context hash while the owner-only API can read the database evidence.
- [x] Upload the final PDF as a Cloudinary raw resource and persist `sourceFileHash`, `evidenceHash`, final `fileHash`, URL, and managed public ID.
- [x] Generate automatically after the last signer and expose idempotent owner GET/POST recovery endpoints for Contract and Appendix artifacts.
- [x] Build each new individual anchor batch from two leaves: frozen source/Appendix hash and final signed artifact hash, preserving verification compatibility for the source target.
- [x] Add authenticated stored/file verification endpoints for the final artifact.
- [x] Update Stage 5 Postman signing, generation, anchoring, and final-file verification requests.

### New APIs

- `POST|GET /api/v1/contracts/:contractId/final-artifact`
- `POST|GET /api/v1/appendices/:appendixId/final-artifact`
- `GET /api/v1/blockchain/verify/final-artifact/:id`
- `POST /api/v1/blockchain/verify/final-artifact/:id/file`

### Validation — 2026-09-15

- Prisma schema validation/client generation passed with Prisma 7.10.0.
- Migration `20260915010000_final_signed_artifacts` was applied successfully to Neon; all 11 migrations are current.
- Backend strict typecheck and production build passed.
- Backend unit tests: 18 suites, 88 tests passed.
- Runtime startup, PostgreSQL connection, new route registration, and `/api/v1/health` smoke test passed.
- Frontend signing was aligned with signature-file upload and explicit consent; lint/typecheck and 49 files/147 tests passed.
- End-to-end acceptance with real Cloudinary credentials, a fully signed new document, and a funded blockchain test wallet remains the manual review step.

## Stage 6.2 — Reliable Blockchain Submission and Reconciliation

- [x] Split transaction broadcast from receipt confirmation; anchor endpoints now return HTTP `202` with a persisted `SUBMITTED` batch.
- [x] Persist `txHash`, wallet nonce, network key, chain ID, registry address, deployment ID, executor, broadcast time, and required confirmations immediately after broadcast.
- [x] Retry the immediate idempotent database update three times without rebroadcasting the transaction.
- [x] Reconcile due `SUBMITTED` batches in the background with database claim tokens and expiring leases so concurrent workers cannot normally process the same row.
- [x] Track receipt block/hash/gas, observed confirmation depth, on-chain batch ID, attempts, retry schedule, and terminal failure details.
- [x] Validate the receipt event, Merkle root, executor, and `ContractRegistry.getBatch()` storage before marking a batch `CONFIRMED`.
- [x] Keep transient RPC errors as retryable `SUBMITTED` state with exponential backoff; mark reverts and integrity mismatches `FAILED`.
- [x] Add owner-scoped `GET /api/v1/blockchain/anchors/:id` and frontend polling for terminal status.
- [x] Make historical verification use the stored chain ID and registry address rather than silently trusting the current address.
- [x] Update environment validation/example and Postman flows for asynchronous anchoring.

### Validation — 2026-09-15

- Prisma schema validation/client generation passed with Prisma 7.10.0.
- Migration `20260915020000_reliable_anchor_reconciliation` was applied successfully to Neon; all 12 migrations are current.
- Backend strict typecheck, production build, and runtime startup/health smoke test passed.
- Backend unit tests: 19 suites, 102 tests passed.
- Frontend lint/typecheck and unit tests passed; 49 files and 148 tests passed.
- The worker was observed starting on the configured interval, and the status route was registered successfully.
- A real funded-network acceptance test remains open; use a non-production wallet and wait until `observedConfirmations >= requiredConfirmations` before verification.

## Stage 6.3 Slice 1 — Gemini Contract Extraction

- [x] Add the official server-side `@google/genai` SDK behind a dedicated `GeminiProvider`.
- [x] Add authenticated owner endpoint `POST /api/v1/contracts/:contractId/versions/:versionId/extraction` for managed draft Contract Versions.
- [x] Download the Cloudinary source and verify its magic bytes plus persisted SHA-256 hash before third-party processing.
- [x] Upload through the Gemini Files API, wait for processing, use JSON-schema constrained generation, and delete the temporary provider file in `finally`.
- [x] Treat document contents as untrusted prompt data and explicitly prohibit legal advice, invented facts, and document-embedded instructions.
- [x] Validate all provider JSON again with nested DTO rules, limits, exact calendar-date checks, unknown-field rejection, and a stable `CONTRACT_EXTRACTION_V1` schema version.
- [x] Persist source version/hash, provider/model, extraction time, structured data, and an atomic audit event without automatically mutating contract title, dates, partner, status, or other authoritative fields.
- [x] Return a matching stored result as `cached: true` to avoid duplicate Gemini cost; support explicit `{ "refresh": true }`.
- [x] Add configuration validation, Swagger DTOs, unit tests, README instructions, and a cumulative Stage 6.3 Postman request.

### Validation — 2026-09-15

- No database migration was required because `contracts.extracted_data` and `audit_logs` already exist.
- Backend strict typecheck and production build passed.
- Backend unit tests: 21 suites, 113 tests passed.
- Runtime startup, route registration, PostgreSQL connection, and health smoke test passed with Gemini optional when not configured.
- Production dependency audit passed with zero known vulnerabilities after upgrading `@nestjs/platform-express` to the patched `12.0.3` release.
- Live provider acceptance remains open; local Gemini configuration is present, but a paid provider request has not been triggered automatically. Test first with a generated non-sensitive demo document and review output before broader use.

## Stage 6.3 Slice 2 — Demo Data and Frontend Review Integration

- [x] Add idempotent `npm run demo:seed` for two realistic partners and three owned `DRAFT` contracts.
- [x] Generate a real PDF for every demo contract, upload it as a managed Cloudinary raw resource, and persist its server-computed SHA-256 hash in Contract Version 1.
- [x] Avoid fake AI output: demo rows keep `contracts.extracted_data` empty until the owner explicitly requests extraction.
- [x] Add a frontend AI API adapter with runtime Zod response validation and mapped backend error states.
- [x] Add a Contract Version detail panel for extraction, intentional paid refresh, structured review, warnings, source hash, provider/model/cache metadata, and legal-review disclosure.
- [x] Restore stored output only when its source version and SHA-256 exactly match the displayed version.
- [x] Keep AI output review-only; no authoritative Contract field is changed automatically.

### Validation — 2026-09-16

- Demo seed inserted 2 partners, 3 contracts, and 3 managed PDF Contract Versions into Neon for `admin@gmail.com`; reruns are designed to skip the stable demo contract codes.
- Backend strict typecheck and production build passed; 21 suites and 113 tests passed.
- Frontend lint, strict typecheck, production build, and unit tests passed; 52 files and 154 tests passed.
- A paid live Gemini call was intentionally not executed by the seed. Trigger it from a demo Contract Version page to review provider output and cache behavior.

## Stage 6.4 Slice 1 — Contract Audit Log and Timeline

- [x] Add authenticated owner-scoped `GET /api/v1/contracts/:contractId/audit-logs` with pagination, actor identity, metadata, and newest-first ordering.
- [x] Include contract, Contract Version, Appendix, signer, AI extraction, signing evidence, and final-artifact events in one contract timeline.
- [x] Record contract, version, Appendix, signer-management, invitation-renewal, and signing-start events atomically with their business mutation.
- [x] Keep audit history append-only at the API layer; no update or delete endpoint is exposed.
- [x] Add a frontend `Lịch sử` workspace tab with accessible timeline, empty/error/loading states, localized event descriptions, and pagination.

### Validation — 2026-09-24

- No database migration was required because the existing `audit_logs` table supports the timeline.
- Backend strict typecheck passed; 23 suites and 121 tests passed.
- Frontend lint and strict typecheck passed; 55 files and 157 tests passed; production build passed.
- Existing records only appear when an older feature already emitted an audit event; the new coverage applies prospectively to newly executed mutations.

## Stage 6.4 Slice 2 — Post-sign Appendix Lifecycle

- [x] Keep the signed base Contract, its frozen signing version, and completed Appendices immutable.
- [x] Allow a new Appendix DRAFT under Contracts in DRAFT, SIGNED, ACTIVE, or EXPIRED status.
- [x] Allow draft Appendix editing, deletion, signer management, and signing start under the same Contract-status policy.
- [x] Block Appendix changes while base Contract signing is in progress and after the Contract is CANCELLED or ARCHIVED.
- [x] Return stable CONTRACT_APPENDICES_NOT_EDITABLE errors and align Swagger descriptions.
- [x] Align frontend routes, controls, and user-facing restriction messages with the backend policy.

### Validation — 2026-09-25

- No database migration was required; the existing Appendix lifecycle already provides an independent signing flow.
- Backend strict typecheck and production build passed; 24 suites and 133 tests passed.
- Frontend lint, strict typecheck, production build, and unit tests passed; 56 files and 165 tests passed.
- Manual acceptance remains open for one complete signed Contract -> new draft Appendix -> Appendix signing -> signed Appendix flow with real storage and signing identities.
