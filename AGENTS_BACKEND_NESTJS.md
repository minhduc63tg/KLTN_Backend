# AGENTS.md — Electronic Contract Backend Implementation Guide

## 1. Purpose

This file is the implementation guide for coding agents working on the backend of the electronic contract management system.

The backend must be implemented with:

- NestJS
- TypeScript
- Prisma ORM
- PostgreSQL
- Passport + JWT
- class-validator / class-transformer
- Swagger / OpenAPI
- Gemini API for AI extraction
- Solidity + Hardhat + ethers.js for blockchain integration

The goal is to keep the backend modular, maintainable, easy to test, and suitable for a university graduation project.

Do not introduce unnecessary abstractions or additional libraries unless there is a concrete technical need.

---

## 2. Core Architecture

Use:

- Client–Server architecture at system level
- Modular Architecture for business domains
- Layered Architecture inside each NestJS module

Typical flow:

```text
HTTP Request
    ↓
Controller
    ↓
Service / Business Logic
    ↓
Prisma / External Provider
    ↓
PostgreSQL / External Service
```

Rules:

- Controllers handle HTTP concerns only.
- Business logic belongs in services.
- Prisma is the only normal access layer to PostgreSQL.
- External integrations must be wrapped in dedicated providers/services.
- Web/mobile clients never connect directly to PostgreSQL.
- Web/mobile clients never call the blockchain directly.
- Blockchain interaction is performed by the backend through `ethers.js`.
- Avoid circular module dependencies.
- Avoid god services and god modules.

---

## 3. Planned NestJS Modules

```text
src/modules/
├── auth/
├── users/
├── partners/
├── contracts/
├── appendices/
├── signers/
├── ai/
├── qr/
├── notifications/
├── reports/
├── blockchain/
├── audit-logs/
└── admin/
```

Recommended common folders:

```text
src/common/
├── decorators/
├── guards/
├── filters/
├── interceptors/
├── pipes/
└── types/
```

---

## 4. PostgreSQL and Prisma Conventions

Use PostgreSQL as the database.

Use these conventions:

- Primary keys: `uuid`
- Foreign keys: `uuid`
- Closed value sets: PostgreSQL enum through Prisma enum
- Flexible structured data: `jsonb`
- Monetary values: `decimal` / `numeric`
- Gas values and blockchain block numbers: `bigint`
- Business dates: `date`
- Event timestamps: prefer `timestamptz`
- Add `UNIQUE`, `CHECK`, FK constraints, and indexes deliberately
- Use snake_case in PostgreSQL
- Use camelCase in Prisma models and map using `@map` / `@@map`

Example:

```prisma
createdAt DateTime @default(now()) @map("created_at") @db.Timestamptz

@@map("contracts")
```

---

## 5. Final Database Design Decisions

### 5.1 USERS

Purpose:

- Store application accounts.
- Account-level roles are only `USER` and `ADMIN`.

Important:

`SIGNER` is NOT a `USERS.role`.

Suggested structure:

```text
USERS
- id uuid PK
- email varchar UNIQUE NOT NULL
- phone varchar NULL
- password_hash varchar NOT NULL
- full_name varchar NOT NULL
- role user_role NOT NULL
- created_at timestamptz NOT NULL
- updated_at timestamptz NULL
```

Enum:

```text
USER
ADMIN
```

---

### 5.2 PARTNERS

A user can manage many partners.

Relationship:

```text
USERS 1 ─── N PARTNERS
```

Suggested fields:

```text
PARTNERS
- id uuid PK
- owner_id uuid FK -> USERS.id
- name varchar NOT NULL
- email varchar NULL
- phone varchar NULL
- address varchar NULL
- created_at timestamptz
- updated_at timestamptz
```

Recommended constraint:

```sql
UNIQUE (owner_id, email)
```

if duplicate partner emails per owner should be prevented.

---

### 5.3 CONTRACTS

`CONTRACTS` stores the logical contract entity and business metadata.

Do NOT store contract file data directly in `CONTRACTS` because files are versioned.

Suggested fields:

```text
CONTRACTS
- id uuid PK
- code varchar UNIQUE NOT NULL
- title varchar NOT NULL
- status contract_status NOT NULL
- partner_id uuid NULL FK -> PARTNERS.id
- created_by uuid NOT NULL FK -> USERS.id
- effective_date date NULL
- expiry_date date NULL
- extracted_data jsonb NULL
- created_at timestamptz
- updated_at timestamptz
```

Relationships:

```text
USERS    1 ─── N CONTRACTS
PARTNERS 1 ─── N CONTRACTS
```

---

### 5.4 CONTRACT_VERSIONS

A contract may have multiple versions.

This is the authoritative table for contract file URL and file hash.

Relationship:

```text
CONTRACTS 1 ─── N CONTRACT_VERSIONS
```

Suggested fields:

```text
CONTRACT_VERSIONS
- id uuid PK
- contract_id uuid NOT NULL FK -> CONTRACTS.id
- version_number int NOT NULL
- file_url varchar NOT NULL
- file_hash varchar NOT NULL
- change_note varchar NULL
- created_by uuid NOT NULL FK -> USERS.id
- created_at timestamptz NOT NULL
```

Required constraints:

```sql
UNIQUE (contract_id, version_number)
CHECK (version_number > 0)
```

Recommended indexes:

```text
contract_id
file_hash
```

Important rule:

The blockchain anchors a specific `CONTRACT_VERSION`, not the general `CONTRACT`.

---

### 5.5 APPENDICES

Final decision:

**Appendices do NOT have a separate version table.**

Do NOT create `APPENDIX_VERSIONS`.

Each appendix stores its own file metadata directly.

Relationship:

```text
CONTRACTS 1 ─── N APPENDICES
```

Suggested fields:

```text
APPENDICES
- id uuid PK
- contract_id uuid NOT NULL FK -> CONTRACTS.id
- code varchar NOT NULL
- title varchar NOT NULL
- status appendix_status / contract_status
- file_url varchar NOT NULL
- file_hash varchar NOT NULL
- effective_date date NULL
- created_by uuid NOT NULL FK -> USERS.id
- created_at timestamptz
- updated_at timestamptz
```

Required/recommended constraint:

```sql
UNIQUE (contract_id, code)
```

Do not add:

```text
version_number
appendix_version_id
APPENDIX_VERSIONS
```

unless the product requirements explicitly change later.

---

## 6. Signer Design

### 6.1 CONTRACT_SIGNERS

A signer may:

- have a registered user account, or
- be a guest with no account.

Therefore:

```text
user_id NULLABLE
```

Suggested fields:

```text
CONTRACT_SIGNERS
- id uuid PK
- contract_id uuid NOT NULL FK -> CONTRACTS.id
- appendix_id uuid NULL FK -> APPENDICES.id
- user_id uuid NULL FK -> USERS.id
- full_name varchar NOT NULL
- email varchar NOT NULL
- signer_role varchar NULL
- status signer_status NOT NULL
- otp_hash varchar NULL
- otp_expires_at timestamptz NULL
- otp_verified_at timestamptz NULL
- signature_image_url varchar NULL
- signed_at timestamptz NULL
- created_at timestamptz
- updated_at timestamptz
```

Use the name:

```text
signer_role
```

not:

```text
role
```

to avoid confusion with `USERS.role`.

### Signer authorization

Registered signer:

- authenticate normally
- signing authorization must still be checked against a matching `CONTRACT_SIGNERS` row

Guest signer:

1. receives signing link + OTP
2. OTP is verified
3. backend issues a short-lived narrowly-scoped token
4. token must only grant access to the exact contract/appendix signing context

Do not issue a normal full USER access token to guest signers.

---

## 7. Signing Reminders and Notification Delivery

Implementation update, 2026-10-21: signing reminders are part of `NotificationsModule`; do not introduce a second reminder queue or restore the old `Reminder` model.

- `Notification` / `notifications` is the source of truth for both the account inbox and the email outbox. Types are `SIGNING_REMINDER`, `SIGNING_COMPLETED` and `DOCUMENT_EXPIRED`.
- Contract, appendix and signer references identify the exact document scope. Guest recipients may have no account (`userId = null`).
- `ContractSigner.lastReminderAt` enforces the shared 24-hour manual/automatic reminder cooldown.
- `NotificationEvent` records processed audit events; unique deduplication keys prevent duplicate event notifications. Delivery leases, provider idempotency keys and bounded retry tracking belong to `Notification`.
- `ReminderStatus` remains the Prisma name for PostgreSQL type `reminder_status`, used by `Notification.status`: `PENDING`, `SENT`, `FAILED`, `CANCELLED`. It is email submission state, separate from `readAt`; `SENT` is not a mailbox delivery/read receipt.
- Migration `20261021020000_remove_legacy_reminders` removed the unused `reminders` table and `reminder_type` enum. Preserve migration history and use a new migration for subsequent schema changes.

---

## 8. Audit Log Design

Suggested fields:

```text
AUDIT_LOGS
- id uuid PK
- entity_type varchar NOT NULL
- entity_id uuid NOT NULL
- action varchar NOT NULL
- actor_id uuid NULL FK -> USERS.id
- actor_type varchar NOT NULL
- metadata jsonb NULL
- created_at timestamptz NOT NULL
```

`actor_id` may be null because some actions may be performed by:

- SYSTEM
- SCHEDULER
- GUEST_SIGNER

Recommended index:

```text
(entity_type, entity_id)
actor_id
created_at
```

---

## 9. Blockchain Purpose

Blockchain is used only for:

- document integrity anchoring
- proof of existence
- Merkle inclusion verification

Blockchain is NOT the primary business database.

Do NOT store:

- PDF files
- full contract text
- personal contract content
- signatures as large binary data

on-chain.

The normal flow is:

```text
Contract Version / Appendix
        ↓
File Hash
        ↓
Leaf Hash
        ↓
Merkle Tree
        ↓
Merkle Root
        ↓
Smart Contract
        ↓
Hardhat Local / Polygon Amoy
```

---

## 10. Blockchain Technology Stack

Use:

- Solidity
- Hardhat
- ethers.js
- Hardhat Local for development/testing
- Polygon Amoy for testnet

Backend blockchain calls must use `ethers.js`.

Required environment variables:

```env
BLOCKCHAIN_RPC_URL=
BLOCKCHAIN_PRIVATE_KEY=
CONTRACT_ADDRESS=
```

Never:

- hard-code private keys
- commit private keys
- return private keys to clients
- log private keys
- expose service-wallet credentials through admin APIs

---

## 11. Blockchain Database Design

### 11.1 ANCHOR_BATCHES

Suggested fields:

```text
ANCHOR_BATCHES
- id uuid PK
- merkle_root varchar NULL
- tx_hash varchar NULL UNIQUE
- strategy anchoring_strategy NOT NULL
- status anchor_status NOT NULL
- item_count int NOT NULL DEFAULT 0
- gas_used bigint NULL
- block_number bigint NULL
- error_message text NULL
- created_at timestamptz NOT NULL
- submitted_at timestamptz NULL
- confirmed_at timestamptz NULL
```

Enums:

```text
AnchoringStrategy:
- INDIVIDUAL
- FIXED_BATCH
- ADAPTIVE_BATCH

AnchorStatus:
- PENDING
- SUBMITTED
- CONFIRMED
- FAILED
```

Store `strategy` on each batch because experimental results must be grouped and compared by strategy.

---

### 11.2 ANCHOR_ITEMS

Final structure:

```text
ANCHOR_ITEMS
- id uuid PK
- batch_id uuid NOT NULL FK -> ANCHOR_BATCHES.id
- contract_version_id uuid NULL FK -> CONTRACT_VERSIONS.id
- appendix_id uuid NULL FK -> APPENDICES.id
- leaf_hash varchar NOT NULL
- merkle_proof jsonb NOT NULL
- position int NOT NULL
```

Relationships:

```text
ANCHOR_BATCHES     1 ─── N ANCHOR_ITEMS
CONTRACT_VERSIONS  1 ─── N ANCHOR_ITEMS
APPENDICES         1 ─── N ANCHOR_ITEMS
```

Required PostgreSQL XOR constraint:

```sql
CHECK (
  (contract_version_id IS NOT NULL AND appendix_id IS NULL)
  OR
  (contract_version_id IS NULL AND appendix_id IS NOT NULL)
)
```

Meaning:

Each anchor item represents exactly one of:

- one contract version
- one appendix

Never both.

Never neither.

---

## 12. Blockchain Module Structure

Recommended structure:

```text
src/modules/blockchain/
├── blockchain.module.ts
├── blockchain.controller.ts
├── blockchain.service.ts
│
├── services/
│   ├── hashing.service.ts
│   ├── merkle.service.ts
│   ├── anchor.service.ts
│   ├── verification.service.ts
│   └── transaction-monitor.service.ts
│
├── providers/
│   ├── blockchain.provider.ts
│   └── smart-contract.provider.ts
│
├── strategies/
│   ├── anchoring-strategy.interface.ts
│   ├── individual-anchoring.strategy.ts
│   ├── fixed-batch-anchoring.strategy.ts
│   └── adaptive-batch-anchoring.strategy.ts
│
├── dto/
│   ├── anchor-document.dto.ts
│   └── verify-document.dto.ts
│
└── types/
    ├── anchor-candidate.type.ts
    ├── anchor-result.type.ts
    └── merkle-proof.type.ts
```

Responsibilities:

### HashingService

- generate deterministic file hashes
- use one consistent encoding convention
- do not mix prefixed and non-prefixed hash formats

### MerkleService

- build Merkle tree
- return Merkle root
- generate proof per item
- verify proof

### AnchorService

- fetch pending items
- delegate batching decision to strategy
- build Merkle tree
- save batch/items
- submit transaction
- save transaction hash/status

### TransactionMonitorService

- monitor submitted transactions
- update:
  - CONFIRMED
  - FAILED
  - block number
  - gas used
  - confirmation timestamp
  - error message if needed

### VerificationService

- recalculate file hash
- recalculate leaf hash
- load Merkle proof
- verify inclusion
- compare with on-chain Merkle root
- return verification result

---

## 13. Pluggable Anchoring Strategies

Do not hard-code one strategy.

Use one common interface from the beginning.

Example concept:

```ts
export interface IAnchoringStrategy {
  selectBatch(candidates: AnchorCandidate[]): Promise<AnchorCandidate[]>;
}
```

Implement:

```text
IAnchoringStrategy
├── IndividualAnchoringStrategy
├── FixedBatchAnchoringStrategy
└── AdaptiveBatchAnchoringStrategy
```

### IndividualAnchoringStrategy

- one document per blockchain transaction
- lowest waiting time
- highest transaction count

### FixedBatchAnchoringStrategy

Use:

- fixed maximum batch size
- fixed maximum waiting time

Flush when either condition is true:

```text
queue size >= configured batch size
OR
oldest item waiting time >= configured window
```

Do not implement only batch size without a time window because low traffic could make documents wait forever.

### AdaptiveBatchAnchoringStrategy

Adjust batch size and/or waiting window according to:

- recent arrival rate
- target anchoring latency
- configured min/max batch size

Keep this strategy behind the same interface as the other two.

Do not bolt Adaptive logic into FixedBatch later.

---

## 14. Experimental Code

Production blockchain code and experimental scripts must remain separate.

Use:

```text
scripts/experiments/
```

for:

- load simulation
- benchmarking
- strategy comparison
- gas measurement
- latency measurement
- throughput measurement

Metrics worth recording:

```text
strategy
document_count
batch_count
transaction_count
average_batch_size
average_anchoring_latency
p95_anchoring_latency
gas_used
gas_per_document
throughput
failed_transactions
```

Do not pollute the production API module with benchmark-only logic.

---

## 15. Smart Contract Guidance

Keep the Solidity contract minimal.

The contract should primarily store anchored Merkle roots and basic anchor metadata.

Conceptual interface:

```solidity
function anchor(bytes32 batchId, bytes32 merkleRoot) external;

function getRoot(bytes32 batchId)
    external
    view
    returns (bytes32);
```

Do not store complete contract data on-chain.

The backend remains responsible for:

- PostgreSQL persistence
- Merkle proofs
- contract/version relationships
- user/signing workflows
- business validation

---

## 16. API Conventions

Use versioned REST APIs:

```text
/api/v1/auth
/api/v1/users
/api/v1/partners
/api/v1/contracts
/api/v1/appendices
/api/v1/signers
/api/v1/ai
/api/v1/qr
/api/v1/contracts/:id/reminders
/api/v1/appendices/:id/reminders
/api/v1/signers/:id/remind
/api/v1/notifications
/api/v1/reports
/api/v1/blockchain
/api/v1/audit-logs
/api/v1/admin
```

Use standard HTTP semantics.

Examples:

```text
POST   /api/v1/contracts
GET    /api/v1/contracts/:id
PATCH  /api/v1/contracts/:id
DELETE /api/v1/contracts/:id

POST   /api/v1/contracts/:id/versions

POST   /api/v1/contracts/:id/appendices

POST   /api/v1/blockchain/anchor
GET    /api/v1/blockchain/verify/contract-version/:id
GET    /api/v1/blockchain/verify/appendix/:id
```

Document APIs with Swagger.

---

## 17. Validation

Use DTO classes and `class-validator`.

Enable a global validation pipe.

Recommended setup:

```ts
new ValidationPipe({
  whitelist: true,
  forbidNonWhitelisted: true,
  transform: true,
});
```

Validate all external inputs.

Do not trust:

- client data
- uploaded file metadata
- AI output
- blockchain RPC responses without handling failures

---

## 18. AI Integration

Use Gemini through a dedicated provider.

Recommended flow:

```text
PDF / Image
   ↓
AI Service
   ↓
Gemini Provider
   ↓
Structured JSON
   ↓
DTO / Schema Validation
   ↓
Business Validation
   ↓
PostgreSQL
```

Never treat raw AI output as authoritative legal interpretation.

AI extraction output may be stored in PostgreSQL `jsonb`.

---

## 19. Authentication and Authorization

Use:

- Passport
- JWT access token
- refresh token mechanism
- password hashing

Recommended common components:

```text
JwtAuthGuard
RolesGuard
@Roles(...)
@CurrentUser()
```

Role checks:

```text
USER
ADMIN
```

Signing authorization must be checked through `CONTRACT_SIGNERS`.

Do not rely on `USERS.role` to authorize signing.

---

## 20. Refresh Token / Session Recommendation

If logout, revoke, and multi-device login are required, use a dedicated table such as:

```text
USER_SESSIONS
- id uuid PK
- user_id uuid FK
- refresh_token_hash varchar
- expires_at timestamptz
- revoked_at timestamptz NULL
- created_at timestamptz
```

Never store raw refresh tokens.

---

## 21. File Storage Rules

Database fields:

```text
file_url
signature_image_url
```

store references only.

Do not store large binary files directly in PostgreSQL unless requirements explicitly change.

The file hash is the integrity identifier.

For contracts:

```text
CONTRACT_VERSION.file_hash
```

For appendices:

```text
APPENDICES.file_hash
```

---

## 22. Deletion and Referential Actions

Be deliberate with cascade behavior.

Recommended examples:

```text
CONTRACTS -> CONTRACT_VERSIONS
ON DELETE CASCADE

CONTRACTS -> APPENDICES
ON DELETE CASCADE

ANCHOR_BATCHES -> ANCHOR_ITEMS
ON DELETE CASCADE
```

Be more conservative with business/audit data.

Do not cascade-delete audit history without explicit product requirements.

Do not remove confirmed blockchain anchor records casually.

Consider soft-delete or deletion restrictions for finalized/signed/anchored entities.

---

## 23. Important PostgreSQL Constraints

At minimum implement:

### Contract version uniqueness

```sql
UNIQUE (contract_id, version_number)
```

### Appendix code uniqueness inside a contract

```sql
UNIQUE (contract_id, code)
```

### Positive contract version

```sql
CHECK (version_number > 0)
```

### Anchor target XOR

```sql
CHECK (
  (contract_version_id IS NOT NULL AND appendix_id IS NULL)
  OR
  (contract_version_id IS NULL AND appendix_id IS NOT NULL)
)
```

Some PostgreSQL `CHECK` constraints may require custom migration SQL because Prisma schema support is not sufficient for every database-level constraint.

Do not remove these constraints merely because Prisma cannot express them directly.

---

## 24. Indexing Guidance

Add indexes for common joins and filters.

Recommended:

```text
PARTNERS.owner_id

CONTRACTS.created_by
CONTRACTS.partner_id
CONTRACTS.status

CONTRACT_VERSIONS.contract_id
CONTRACT_VERSIONS.file_hash

APPENDICES.contract_id
APPENDICES.file_hash

CONTRACT_SIGNERS.contract_id
CONTRACT_SIGNERS.appendix_id
CONTRACT_SIGNERS.user_id
CONTRACT_SIGNERS.email

REMINDERS.contract_id
REMINDERS(status, scheduled_at)

ANCHOR_BATCHES.strategy
ANCHOR_BATCHES.status

ANCHOR_ITEMS.batch_id
ANCHOR_ITEMS.contract_version_id
ANCHOR_ITEMS.appendix_id

AUDIT_LOGS(entity_type, entity_id)
AUDIT_LOGS.actor_id
AUDIT_LOGS.created_at
```

Do not add indexes blindly to every column.

---

## 25. Coding Conventions

- Use strict TypeScript where practical.
- Use explicit types at public boundaries.
- Use `async/await`.
- Use NestJS dependency injection.
- Keep DTOs separate from Prisma persistence models.
- Do not expose Prisma models directly as API response contracts if a DTO is more appropriate.
- Use kebab-case filenames.

Examples:

```text
contract.controller.ts
contract.service.ts
create-contract.dto.ts
contract-version.service.ts
anchor.service.ts
merkle.service.ts
jwt.strategy.ts
prisma.service.ts
```

---

## 26. Error Handling

Use consistent API errors.

Distinguish:

```text
400 Bad Request
401 Unauthorized
403 Forbidden
404 Not Found
409 Conflict
422 Unprocessable Entity
500 Internal Server Error
```

Do not leak:

- stack traces
- environment variables
- database connection strings
- private keys
- provider secrets

Useful business errors should be machine-readable where appropriate.

Examples:

```text
CONTRACT_VERSION_ALREADY_EXISTS
APPENDIX_CODE_ALREADY_EXISTS
SIGNER_NOT_AUTHORIZED
OTP_EXPIRED
OTP_INVALID
ANCHOR_TRANSACTION_FAILED
DOCUMENT_HASH_MISMATCH
MERKLE_PROOF_INVALID
```

---

## 27. Testing Priorities

### Unit tests

Prioritize:

- AuthService
- ContractService
- ContractVersionService
- AppendixService
- SignerService
- OTP logic
- HashingService
- MerkleService
- anchoring strategies
- AnchorService
- VerificationService
- ReminderService
- AI result validation

### Integration tests

Prioritize:

- PostgreSQL + Prisma
- auth flow
- contract CRUD
- contract version creation
- appendix CRUD
- signing flow
- anchoring workflow

### E2E

Core flow:

```text
Register
  ↓
Login
  ↓
Create Contract
  ↓
Create Contract Version
  ↓
Add Signers
  ↓
OTP
  ↓
Sign
  ↓
Hash
  ↓
Anchor
  ↓
Verify
```

Also test appendix anchoring:

```text
Create Appendix
  ↓
Hash
  ↓
Anchor
  ↓
Verify
```

---

## 28. Recommended Development Order

Implement roughly in this order:

1. NestJS project setup
2. Configuration module
3. Prisma + PostgreSQL
4. Global validation / exception infrastructure
5. Authentication
6. Users
7. Partners
8. Contracts
9. Contract versions
10. Appendices
11. Signers + OTP
12. File storage + hashing
13. Blockchain base provider
14. Smart contract
15. Merkle service
16. Individual anchoring
17. Fixed batch anchoring
18. Adaptive batch anchoring
19. Transaction monitoring
20. Blockchain verification
21. QR verification
22. AI extraction
23. Reminders / notifications
24. Reports
25. Audit logs
26. Admin
27. Swagger
28. Tests
29. Docker / CI

Start learning and validating Solidity/Hardhat in parallel with early backend work.

---

## 29. Core Business Flow

The backend must first make this path work end-to-end:

```text
Authentication
      ↓
Contract Management
      ↓
Contract Version
      ↓
Signer Management
      ↓
Signing
      ↓
Hashing
      ↓
Blockchain Anchoring
      ↓
Verification
```

Do not overbuild secondary features before the core path works.

---

## 30. Final Data Relationship Summary

```text
USERS
 ├── 1:N PARTNERS
 ├── 1:N CONTRACTS
 ├── 1:N CONTRACT_VERSIONS (created_by)
 ├── 1:N APPENDICES (created_by)
 └── 1:N AUDIT_LOGS

PARTNERS
 └── 1:N CONTRACTS

CONTRACTS
 ├── 1:N CONTRACT_VERSIONS
 ├── 1:N APPENDICES
 ├── 1:N CONTRACT_SIGNERS
 └── 1:N REMINDERS

CONTRACT_VERSIONS
 └── 1:N ANCHOR_ITEMS

APPENDICES
 └── 1:N ANCHOR_ITEMS

ANCHOR_BATCHES
 └── 1:N ANCHOR_ITEMS
```

Blockchain path for contracts:

```text
CONTRACT
   ↓
CONTRACT_VERSION
   ↓
file_hash
   ↓
ANCHOR_ITEM
   ↓
ANCHOR_BATCH
   ↓
merkle_root
   ↓
Blockchain
```

Blockchain path for appendices:

```text
CONTRACT
   ↓
APPENDIX
   ↓
file_hash
   ↓
ANCHOR_ITEM
   ↓
ANCHOR_BATCH
   ↓
merkle_root
   ↓
Blockchain
```

---

## 31. Rules for Coding Agents

Before implementing any feature:

1. Check existing module boundaries.
2. Reuse existing services/providers instead of duplicating logic.
3. Keep database access in the relevant service/repository layer.
4. Keep external integrations behind providers.
5. Follow the PostgreSQL/Prisma schema and migrations.
6. Preserve authorization boundaries.
7. Validate every external input.
8. Add meaningful error handling.
9. Add or update tests.
10. Do not introduce a new library when the current stack can solve the problem cleanly.
11. Do not silently change database relationships.
12. Do not create `APPENDIX_VERSIONS`.
13. Do not move contract file hashes back into `CONTRACTS`.
14. Do not make `SIGNER` a `USERS.role`.
15. Do not let clients call the blockchain directly.
16. Do not put full contract documents on-chain.
17. Do not hard-code secrets.
18. Do not replace PostgreSQL constraints with application-only validation when a database constraint is required.
19. Keep all three anchoring strategies behind the same interface.
20. Keep experimental benchmarking code separate from production code.

Before making a large architectural or schema change, explain the trade-off and preserve the existing design unless there is a concrete reason to change it.

---

## 32. Immediate Implementation Target

When starting from an empty or partial backend, the first milestone should be:

```text
Prisma schema
    ↓
Migration
    ↓
Auth
    ↓
Contracts
    ↓
Contract Versions
    ↓
Appendices
    ↓
Signers
    ↓
Hashing
    ↓
Blockchain base integration
```

Do not begin with Adaptive Batch implementation before the normal persistence, hashing, Merkle, and Individual Anchoring flow is working.

The safest blockchain implementation progression is:

```text
Hashing
  ↓
MerkleService
  ↓
Hardhat Local
  ↓
Solidity anchor contract
  ↓
ethers.js provider
  ↓
Individual Anchoring
  ↓
Verification
  ↓
Fixed Batch
  ↓
Adaptive Batch
  ↓
Polygon Amoy experiments
```
