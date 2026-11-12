BEGIN;
SET LOCAL lock_timeout = '10s';
CREATE TYPE "signature_format" AS ENUM ('LEGACY_EVIDENCE', 'PADES');

-- Existing documents keep the image + evidence-page format; new signing sessions opt in to PADES.
ALTER TABLE "contracts" ADD COLUMN "signature_format" "signature_format" NOT NULL DEFAULT 'LEGACY_EVIDENCE';
ALTER TABLE "appendices" ADD COLUMN "signature_format" "signature_format" NOT NULL DEFAULT 'LEGACY_EVIDENCE';

ALTER TABLE "signing_evidence"
  ADD COLUMN "signature_field_name" VARCHAR(100),
  ADD COLUMN "certificate_serial" VARCHAR(64),
  ADD COLUMN "signing_credential_id" UUID,
  ADD COLUMN "pades_level" VARCHAR(10),
  ADD COLUMN "timestamp_at" TIMESTAMPTZ(6),
  ADD COLUMN "signed_revision_hash" VARCHAR(66);

CREATE TABLE "signed_pdf_revisions" (
  "id" UUID NOT NULL,
  "document_key" VARCHAR(80) NOT NULL,
  "contract_id" UUID NOT NULL,
  "appendix_id" UUID,
  "revision" INTEGER NOT NULL,
  "signer_id" UUID,
  "file_url" VARCHAR(2048) NOT NULL,
  "file_public_id" VARCHAR(500) NOT NULL,
  "file_hash" VARCHAR(66) NOT NULL,
  "created_at" TIMESTAMPTZ(6) NOT NULL DEFAULT CURRENT_TIMESTAMP,
  CONSTRAINT "signed_pdf_revisions_pkey" PRIMARY KEY ("id"),
  CONSTRAINT "signed_pdf_revisions_contract_id_fkey" FOREIGN KEY ("contract_id") REFERENCES "contracts"("id") ON DELETE CASCADE,
  CONSTRAINT "signed_pdf_revisions_appendix_id_fkey" FOREIGN KEY ("appendix_id") REFERENCES "appendices"("id") ON DELETE CASCADE,
  CONSTRAINT "signed_pdf_revisions_revision_check" CHECK ("revision" >= 0)
);
CREATE UNIQUE INDEX "signed_pdf_revisions_document_key_revision_key" ON "signed_pdf_revisions"("document_key", "revision");
CREATE INDEX "signed_pdf_revisions_contract_id_idx" ON "signed_pdf_revisions"("contract_id");
CREATE INDEX "signed_pdf_revisions_appendix_id_idx" ON "signed_pdf_revisions"("appendix_id");
COMMIT;
