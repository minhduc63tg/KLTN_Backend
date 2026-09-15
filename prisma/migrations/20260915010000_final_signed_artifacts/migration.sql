CREATE TYPE "signing_authorization_method" AS ENUM ('ACCOUNT_SESSION', 'GUEST_OTP');

CREATE TABLE "signing_evidence" (
    "id" UUID NOT NULL,
    "signer_id" UUID NOT NULL,
    "contract_id" UUID NOT NULL,
    "appendix_id" UUID,
    "source_document_hash" VARCHAR(66) NOT NULL,
    "signature_image_hash" VARCHAR(66) NOT NULL,
    "signature_public_id" VARCHAR(500) NOT NULL,
    "authorization_method" "signing_authorization_method" NOT NULL,
    "consented_at" TIMESTAMPTZ(6) NOT NULL,
    "ip_address" VARCHAR(64),
    "user_agent" VARCHAR(1000),
    "created_at" TIMESTAMPTZ(6) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    CONSTRAINT "signing_evidence_pkey" PRIMARY KEY ("id")
);

CREATE TABLE "final_signed_artifacts" (
    "id" UUID NOT NULL,
    "contract_id" UUID,
    "appendix_id" UUID,
    "source_file_hash" VARCHAR(66) NOT NULL,
    "evidence_hash" VARCHAR(66) NOT NULL,
    "file_url" VARCHAR(2048) NOT NULL,
    "file_hash" VARCHAR(66) NOT NULL,
    "file_public_id" VARCHAR(500) NOT NULL,
    "format_version" VARCHAR(50) NOT NULL DEFAULT 'SIGNED_PDF_V1',
    "generated_at" TIMESTAMPTZ(6) NOT NULL,
    "created_at" TIMESTAMPTZ(6) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    CONSTRAINT "final_signed_artifacts_pkey" PRIMARY KEY ("id")
);

CREATE UNIQUE INDEX "signing_evidence_signer_id_key" ON "signing_evidence"("signer_id");
CREATE INDEX "signing_evidence_contract_id_idx" ON "signing_evidence"("contract_id");
CREATE INDEX "signing_evidence_appendix_id_idx" ON "signing_evidence"("appendix_id");
CREATE INDEX "signing_evidence_source_document_hash_idx" ON "signing_evidence"("source_document_hash");

CREATE UNIQUE INDEX "final_signed_artifacts_contract_id_key" ON "final_signed_artifacts"("contract_id");
CREATE UNIQUE INDEX "final_signed_artifacts_appendix_id_key" ON "final_signed_artifacts"("appendix_id");
CREATE INDEX "final_signed_artifacts_file_hash_idx" ON "final_signed_artifacts"("file_hash");
CREATE INDEX "final_signed_artifacts_evidence_hash_idx" ON "final_signed_artifacts"("evidence_hash");

ALTER TABLE "signing_evidence"
ADD CONSTRAINT "signing_evidence_signer_id_fkey"
FOREIGN KEY ("signer_id") REFERENCES "contract_signers"("id") ON DELETE CASCADE ON UPDATE CASCADE;

ALTER TABLE "signing_evidence"
ADD CONSTRAINT "signing_evidence_contract_id_fkey"
FOREIGN KEY ("contract_id") REFERENCES "contracts"("id") ON DELETE CASCADE ON UPDATE CASCADE;

ALTER TABLE "signing_evidence"
ADD CONSTRAINT "signing_evidence_appendix_id_fkey"
FOREIGN KEY ("appendix_id") REFERENCES "appendices"("id") ON DELETE CASCADE ON UPDATE CASCADE;

ALTER TABLE "final_signed_artifacts"
ADD CONSTRAINT "final_signed_artifacts_contract_id_fkey"
FOREIGN KEY ("contract_id") REFERENCES "contracts"("id") ON DELETE CASCADE ON UPDATE CASCADE;

ALTER TABLE "final_signed_artifacts"
ADD CONSTRAINT "final_signed_artifacts_appendix_id_fkey"
FOREIGN KEY ("appendix_id") REFERENCES "appendices"("id") ON DELETE CASCADE ON UPDATE CASCADE;

ALTER TABLE "signing_evidence"
ADD CONSTRAINT "signing_evidence_hash_format_check"
CHECK (
    "source_document_hash" ~ '^0x[0-9a-f]{64}$'
    AND "signature_image_hash" ~ '^0x[0-9a-f]{64}$'
);

ALTER TABLE "final_signed_artifacts"
ADD CONSTRAINT "final_signed_artifacts_exactly_one_target_check"
CHECK (("contract_id" IS NOT NULL)::integer + ("appendix_id" IS NOT NULL)::integer = 1);

ALTER TABLE "final_signed_artifacts"
ADD CONSTRAINT "final_signed_artifacts_hash_format_check"
CHECK (
    "source_file_hash" ~ '^0x[0-9a-f]{64}$'
    AND "evidence_hash" ~ '^0x[0-9a-f]{64}$'
    AND "file_hash" ~ '^0x[0-9a-f]{64}$'
);

ALTER TABLE "anchor_items"
ADD COLUMN "final_artifact_id" UUID;

ALTER TABLE "anchor_items"
ADD CONSTRAINT "anchor_items_final_artifact_id_fkey"
FOREIGN KEY ("final_artifact_id") REFERENCES "final_signed_artifacts"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

CREATE INDEX "anchor_items_final_artifact_id_idx" ON "anchor_items"("final_artifact_id");

ALTER TABLE "anchor_items"
DROP CONSTRAINT "anchor_items_exactly_one_target_check";

ALTER TABLE "anchor_items"
ADD CONSTRAINT "anchor_items_exactly_one_target_check"
CHECK (
    ("contract_version_id" IS NOT NULL)::integer
    + ("appendix_id" IS NOT NULL)::integer
    + ("final_artifact_id" IS NOT NULL)::integer = 1
);
