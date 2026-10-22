BEGIN;
SET LOCAL lock_timeout = '10s';

ALTER TABLE "public_verifications"
  ADD COLUMN "public_code" VARCHAR(43),
  ADD COLUMN "issued_at" TIMESTAMPTZ(6) NOT NULL DEFAULT CURRENT_TIMESTAMP,
  ADD COLUMN "revoked_at" TIMESTAMPTZ(6),
  ADD COLUMN "revision" INTEGER NOT NULL DEFAULT 1;

UPDATE "public_verifications" SET "issued_at" = "updated_at";
CREATE UNIQUE INDEX "public_verifications_public_code_key" ON "public_verifications"("public_code");
ALTER TABLE "public_verifications" ADD CONSTRAINT "public_verifications_revision_positive" CHECK ("revision" > 0);

-- Preserve all previously shared codes. Allocate a recoverable public identifier
-- only after explicit owner request, never during GET or automatic migration.
COMMIT;
