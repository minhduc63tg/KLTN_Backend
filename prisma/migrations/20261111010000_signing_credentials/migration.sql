BEGIN;
SET LOCAL lock_timeout = '10s';
CREATE TABLE "signing_credentials" (
  "id" UUID NOT NULL,
  "provider" VARCHAR(50) NOT NULL,
  "user_id" UUID,
  "signer_id" UUID,
  "subject_name" VARCHAR(255) NOT NULL,
  "email" VARCHAR(320) NOT NULL,
  "serial_number" VARCHAR(64) NOT NULL,
  "certificate_pem" TEXT NOT NULL,
  "keystore" BYTEA,
  "keystore_salt" BYTEA,
  "not_before" TIMESTAMPTZ(6) NOT NULL,
  "not_after" TIMESTAMPTZ(6) NOT NULL,
  "revoked_at" TIMESTAMPTZ(6),
  "created_at" TIMESTAMPTZ(6) NOT NULL DEFAULT CURRENT_TIMESTAMP,
  CONSTRAINT "signing_credentials_pkey" PRIMARY KEY ("id"),
  CONSTRAINT "signing_credentials_user_id_fkey" FOREIGN KEY ("user_id") REFERENCES "users"("id") ON DELETE SET NULL,
  CONSTRAINT "signing_credentials_signer_id_fkey" FOREIGN KEY ("signer_id") REFERENCES "contract_signers"("id") ON DELETE SET NULL,
  CONSTRAINT "signing_credentials_validity_check" CHECK ("not_after" > "not_before")
);
CREATE UNIQUE INDEX "signing_credentials_signer_id_key" ON "signing_credentials"("signer_id");
CREATE UNIQUE INDEX "signing_credentials_serial_number_key" ON "signing_credentials"("serial_number");
CREATE INDEX "signing_credentials_user_id_revoked_at_idx" ON "signing_credentials"("user_id", "revoked_at");
COMMIT;
