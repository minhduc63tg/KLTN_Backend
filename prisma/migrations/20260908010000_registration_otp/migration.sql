ALTER TABLE "users"
ADD COLUMN "email_verified_at" TIMESTAMPTZ(6),
ADD COLUMN "registration_otp_hash" VARCHAR(64),
ADD COLUMN "registration_otp_expires_at" TIMESTAMPTZ(6),
ADD COLUMN "registration_otp_attempt_count" INTEGER NOT NULL DEFAULT 0;

-- Accounts created before registration verification are already trusted.
UPDATE "users"
SET "email_verified_at" = "created_at"
WHERE "email_verified_at" IS NULL;

ALTER TABLE "users"
ADD CONSTRAINT "users_registration_otp_attempt_count_non_negative_check"
CHECK ("registration_otp_attempt_count" >= 0);