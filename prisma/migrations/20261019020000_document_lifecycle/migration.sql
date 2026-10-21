-- Additive migration: no signatures, documents or blockchain evidence are removed.
ALTER TYPE "contract_status" ADD VALUE IF NOT EXISTS 'REJECTED';
ALTER TYPE "appendix_status" ADD VALUE IF NOT EXISTS 'REJECTED';
ALTER TYPE "signer_status" ADD VALUE IF NOT EXISTS 'CANCELLED';
ALTER TABLE "contracts"
  ADD COLUMN "archived_at" TIMESTAMPTZ(6),
  ADD COLUMN "closed_at" TIMESTAMPTZ(6),
  ADD COLUMN "closure_reason" VARCHAR(1000);
ALTER TABLE "appendices"
  ADD COLUMN "archived_at" TIMESTAMPTZ(6),
  ADD COLUMN "closed_at" TIMESTAMPTZ(6),
  ADD COLUMN "closure_reason" VARCHAR(1000);
ALTER TABLE "contract_signers"
  ADD COLUMN "declined_at" TIMESTAMPTZ(6),
  ADD COLUMN "decline_reason" VARCHAR(1000);
CREATE INDEX "contracts_archived_at_idx" ON "contracts"("archived_at");
CREATE INDEX "appendices_archived_at_idx" ON "appendices"("archived_at");
CREATE INDEX "contracts_expiry_date_status_idx" ON "contracts"("expiry_date", "status");
