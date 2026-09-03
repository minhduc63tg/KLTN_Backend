ALTER TABLE "contract_signers"
ADD COLUMN "invitation_token_hash" VARCHAR(64),
ADD COLUMN "invitation_expires_at" TIMESTAMPTZ(6),
ADD COLUMN "otp_attempt_count" INTEGER NOT NULL DEFAULT 0,
ADD COLUMN "otp_last_sent_at" TIMESTAMPTZ(6);

CREATE UNIQUE INDEX "contract_signers_invitation_token_hash_key"
ON "contract_signers"("invitation_token_hash");

CREATE INDEX "contract_signers_contract_id_appendix_id_status_idx"
ON "contract_signers"("contract_id", "appendix_id", "status");

-- A signer email may occur once per exact signing context.
CREATE UNIQUE INDEX "contract_signers_contract_email_unique"
ON "contract_signers"("contract_id", LOWER("email"))
WHERE "appendix_id" IS NULL;

CREATE UNIQUE INDEX "contract_signers_appendix_email_unique"
ON "contract_signers"("appendix_id", LOWER("email"))
WHERE "appendix_id" IS NOT NULL;

ALTER TABLE "contract_signers"
ADD CONSTRAINT "contract_signers_email_lowercase_check"
CHECK ("email" = LOWER("email"));

ALTER TABLE "contract_signers"
ADD CONSTRAINT "contract_signers_otp_attempt_count_non_negative_check"
CHECK ("otp_attempt_count" >= 0);

ALTER TABLE "contract_signers"
ADD CONSTRAINT "contract_signers_signed_fields_check"
CHECK (
    "status" <> 'SIGNED'
    OR ("signed_at" IS NOT NULL AND "signature_image_url" IS NOT NULL)
);
