-- Store only a one-way hash of each opaque public verification code.
CREATE TABLE "public_verifications" (
    "id" UUID NOT NULL,
    "code_hash" VARCHAR(64) NOT NULL,
    "contract_version_id" UUID,
    "appendix_id" UUID,
    "created_by" UUID NOT NULL,
    "created_at" TIMESTAMPTZ(6) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updated_at" TIMESTAMPTZ(6) NOT NULL,

    CONSTRAINT "public_verifications_pkey" PRIMARY KEY ("id")
);

CREATE UNIQUE INDEX "public_verifications_code_hash_key"
ON "public_verifications"("code_hash");

CREATE UNIQUE INDEX "public_verifications_contract_version_id_key"
ON "public_verifications"("contract_version_id");

CREATE UNIQUE INDEX "public_verifications_appendix_id_key"
ON "public_verifications"("appendix_id");

CREATE INDEX "public_verifications_created_by_idx"
ON "public_verifications"("created_by");

ALTER TABLE "public_verifications"
ADD CONSTRAINT "public_verifications_contract_version_id_fkey"
FOREIGN KEY ("contract_version_id") REFERENCES "contract_versions"("id")
ON DELETE CASCADE ON UPDATE CASCADE;

ALTER TABLE "public_verifications"
ADD CONSTRAINT "public_verifications_appendix_id_fkey"
FOREIGN KEY ("appendix_id") REFERENCES "appendices"("id")
ON DELETE CASCADE ON UPDATE CASCADE;

ALTER TABLE "public_verifications"
ADD CONSTRAINT "public_verifications_created_by_fkey"
FOREIGN KEY ("created_by") REFERENCES "users"("id")
ON DELETE RESTRICT ON UPDATE CASCADE;

ALTER TABLE "public_verifications"
ADD CONSTRAINT "public_verifications_exactly_one_target_check"
CHECK (
    ("contract_version_id" IS NOT NULL AND "appendix_id" IS NULL)
    OR
    ("contract_version_id" IS NULL AND "appendix_id" IS NOT NULL)
);

ALTER TABLE "public_verifications"
ADD CONSTRAINT "public_verifications_code_hash_format_check"
CHECK ("code_hash" ~ '^[0-9a-f]{64}$');
