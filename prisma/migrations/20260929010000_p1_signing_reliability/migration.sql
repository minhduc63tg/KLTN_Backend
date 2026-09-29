CREATE TYPE "invitation_delivery_status" AS ENUM ('NOT_REQUIRED', 'NOT_SENT', 'PENDING', 'SENT', 'FAILED');
CREATE TYPE "finalization_status" AS ENUM ('NOT_STARTED', 'PENDING', 'PROCESSING', 'READY', 'FAILED');

ALTER TABLE "contract_versions"
ADD COLUMN "extracted_data" JSONB,
ADD COLUMN "extraction_revision" INTEGER NOT NULL DEFAULT 0;

UPDATE "contract_versions" AS version
SET "extracted_data" = contract."extracted_data", "extraction_revision" = 1
FROM "contracts" AS contract
WHERE contract."id" = version."contract_id"
  AND contract."extracted_data" IS NOT NULL
  AND contract."extracted_data"->>'sourceVersionId' = version."id"::text;

ALTER TABLE "contract_signers"
ADD COLUMN "invitation_delivery_status" "invitation_delivery_status" NOT NULL DEFAULT 'NOT_REQUIRED',
ADD COLUMN "invitation_delivery_attempts" INTEGER NOT NULL DEFAULT 0,
ADD COLUMN "invitation_delivery_error" TEXT,
ADD COLUMN "document_viewed_at" TIMESTAMPTZ(6),
ADD COLUMN "viewed_document_hash" VARCHAR(66);

UPDATE "contract_signers"
SET "invitation_delivery_status" = CASE
  WHEN "user_id" IS NOT NULL THEN 'NOT_REQUIRED'::"invitation_delivery_status"
  WHEN "invitation_token_hash" IS NOT NULL THEN 'SENT'::"invitation_delivery_status"
  ELSE 'NOT_SENT'::"invitation_delivery_status"
END;

ALTER TABLE "contract_signers"
ADD CONSTRAINT "contract_signers_viewed_document_hash_format_check"
CHECK ("viewed_document_hash" IS NULL OR "viewed_document_hash" ~ '^0x[0-9a-f]{64}$');

ALTER TABLE "contracts"
ADD COLUMN "finalization_status" "finalization_status" NOT NULL DEFAULT 'NOT_STARTED',
ADD COLUMN "finalization_attempts" INTEGER NOT NULL DEFAULT 0,
ADD COLUMN "finalization_error" TEXT;

ALTER TABLE "appendices"
ADD COLUMN "finalization_status" "finalization_status" NOT NULL DEFAULT 'NOT_STARTED',
ADD COLUMN "finalization_attempts" INTEGER NOT NULL DEFAULT 0,
ADD COLUMN "finalization_error" TEXT;

UPDATE "contracts"
SET "finalization_status" = CASE
  WHEN EXISTS (SELECT 1 FROM "final_signed_artifacts" artifact WHERE artifact."contract_id" = "contracts"."id") THEN 'READY'::"finalization_status"
  WHEN "status" = 'SIGNED' THEN 'FAILED'::"finalization_status"
  ELSE 'NOT_STARTED'::"finalization_status"
END,
"finalization_error" = CASE
  WHEN "status" = 'SIGNED' AND NOT EXISTS (SELECT 1 FROM "final_signed_artifacts" artifact WHERE artifact."contract_id" = "contracts"."id")
  THEN 'Final artifact was missing before finalization tracking was enabled.'
  ELSE NULL
END;

UPDATE "appendices"
SET "finalization_status" = CASE
  WHEN EXISTS (SELECT 1 FROM "final_signed_artifacts" artifact WHERE artifact."appendix_id" = "appendices"."id") THEN 'READY'::"finalization_status"
  WHEN "status" = 'SIGNED' THEN 'FAILED'::"finalization_status"
  ELSE 'NOT_STARTED'::"finalization_status"
END,
"finalization_error" = CASE
  WHEN "status" = 'SIGNED' AND NOT EXISTS (SELECT 1 FROM "final_signed_artifacts" artifact WHERE artifact."appendix_id" = "appendices"."id")
  THEN 'Final artifact was missing before finalization tracking was enabled.'
  ELSE NULL
END;

CREATE INDEX "contracts_finalization_status_idx" ON "contracts"("finalization_status");
CREATE INDEX "appendices_finalization_status_idx" ON "appendices"("finalization_status");
CREATE INDEX "contract_signers_invitation_delivery_status_idx" ON "contract_signers"("invitation_delivery_status");
