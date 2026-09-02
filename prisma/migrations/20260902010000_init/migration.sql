-- CreateSchema
CREATE SCHEMA IF NOT EXISTS "public";

-- CreateEnum
CREATE TYPE "user_role" AS ENUM ('USER', 'ADMIN');

-- CreateEnum
CREATE TYPE "contract_status" AS ENUM ('DRAFT', 'PENDING_SIGNATURE', 'PARTIALLY_SIGNED', 'SIGNED', 'ACTIVE', 'EXPIRED', 'CANCELLED', 'ARCHIVED');

-- CreateEnum
CREATE TYPE "appendix_status" AS ENUM ('DRAFT', 'PENDING_SIGNATURE', 'SIGNED', 'ACTIVE', 'EXPIRED', 'CANCELLED', 'ARCHIVED');

-- CreateEnum
CREATE TYPE "signer_status" AS ENUM ('PENDING', 'OTP_VERIFIED', 'SIGNED', 'DECLINED', 'EXPIRED');

-- CreateEnum
CREATE TYPE "reminder_type" AS ENUM ('SIGNING', 'CONTRACT_EXPIRY');

-- CreateEnum
CREATE TYPE "reminder_status" AS ENUM ('PENDING', 'SENT', 'FAILED', 'CANCELLED');

-- CreateEnum
CREATE TYPE "anchoring_strategy" AS ENUM ('INDIVIDUAL', 'FIXED_BATCH', 'ADAPTIVE_BATCH');

-- CreateEnum
CREATE TYPE "anchor_status" AS ENUM ('PENDING', 'SUBMITTED', 'CONFIRMED', 'FAILED');

-- CreateTable
CREATE TABLE "users" (
    "id" UUID NOT NULL,
    "email" VARCHAR(320) NOT NULL,
    "phone" VARCHAR(30),
    "password_hash" VARCHAR(255) NOT NULL,
    "full_name" VARCHAR(255) NOT NULL,
    "role" "user_role" NOT NULL DEFAULT 'USER',
    "created_at" TIMESTAMPTZ(6) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updated_at" TIMESTAMPTZ(6) NOT NULL,

    CONSTRAINT "users_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "user_sessions" (
    "id" UUID NOT NULL,
    "user_id" UUID NOT NULL,
    "refresh_token_hash" VARCHAR(255) NOT NULL,
    "expires_at" TIMESTAMPTZ(6) NOT NULL,
    "revoked_at" TIMESTAMPTZ(6),
    "created_at" TIMESTAMPTZ(6) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "user_sessions_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "partners" (
    "id" UUID NOT NULL,
    "owner_id" UUID NOT NULL,
    "name" VARCHAR(255) NOT NULL,
    "email" VARCHAR(320),
    "phone" VARCHAR(30),
    "address" VARCHAR(500),
    "created_at" TIMESTAMPTZ(6) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updated_at" TIMESTAMPTZ(6) NOT NULL,

    CONSTRAINT "partners_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "contracts" (
    "id" UUID NOT NULL,
    "code" VARCHAR(100) NOT NULL,
    "title" VARCHAR(500) NOT NULL,
    "status" "contract_status" NOT NULL DEFAULT 'DRAFT',
    "partner_id" UUID,
    "created_by" UUID NOT NULL,
    "effective_date" DATE,
    "expiry_date" DATE,
    "extracted_data" JSONB,
    "created_at" TIMESTAMPTZ(6) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updated_at" TIMESTAMPTZ(6) NOT NULL,

    CONSTRAINT "contracts_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "contract_versions" (
    "id" UUID NOT NULL,
    "contract_id" UUID NOT NULL,
    "version_number" INTEGER NOT NULL,
    "file_url" VARCHAR(2048) NOT NULL,
    "file_hash" VARCHAR(66) NOT NULL,
    "change_note" VARCHAR(1000),
    "created_by" UUID NOT NULL,
    "created_at" TIMESTAMPTZ(6) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "contract_versions_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "appendices" (
    "id" UUID NOT NULL,
    "contract_id" UUID NOT NULL,
    "code" VARCHAR(100) NOT NULL,
    "title" VARCHAR(500) NOT NULL,
    "status" "appendix_status" NOT NULL DEFAULT 'DRAFT',
    "file_url" VARCHAR(2048) NOT NULL,
    "file_hash" VARCHAR(66) NOT NULL,
    "effective_date" DATE,
    "created_by" UUID NOT NULL,
    "created_at" TIMESTAMPTZ(6) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updated_at" TIMESTAMPTZ(6) NOT NULL,

    CONSTRAINT "appendices_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "contract_signers" (
    "id" UUID NOT NULL,
    "contract_id" UUID NOT NULL,
    "appendix_id" UUID,
    "user_id" UUID,
    "full_name" VARCHAR(255) NOT NULL,
    "email" VARCHAR(320) NOT NULL,
    "signer_role" VARCHAR(100),
    "status" "signer_status" NOT NULL DEFAULT 'PENDING',
    "otp_hash" VARCHAR(255),
    "otp_expires_at" TIMESTAMPTZ(6),
    "otp_verified_at" TIMESTAMPTZ(6),
    "signature_image_url" VARCHAR(2048),
    "signed_at" TIMESTAMPTZ(6),
    "created_at" TIMESTAMPTZ(6) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updated_at" TIMESTAMPTZ(6) NOT NULL,

    CONSTRAINT "contract_signers_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "reminders" (
    "id" UUID NOT NULL,
    "contract_id" UUID NOT NULL,
    "type" "reminder_type" NOT NULL,
    "status" "reminder_status" NOT NULL DEFAULT 'PENDING',
    "scheduled_at" TIMESTAMPTZ(6) NOT NULL,
    "sent_at" TIMESTAMPTZ(6),
    "attempt_count" INTEGER NOT NULL DEFAULT 0,
    "recipient_email" VARCHAR(320) NOT NULL,

    CONSTRAINT "reminders_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "audit_logs" (
    "id" UUID NOT NULL,
    "entity_type" VARCHAR(100) NOT NULL,
    "entity_id" UUID NOT NULL,
    "action" VARCHAR(100) NOT NULL,
    "actor_id" UUID,
    "actor_type" VARCHAR(50) NOT NULL,
    "metadata" JSONB,
    "created_at" TIMESTAMPTZ(6) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "audit_logs_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "anchor_batches" (
    "id" UUID NOT NULL,
    "merkle_root" VARCHAR(66),
    "tx_hash" VARCHAR(66),
    "strategy" "anchoring_strategy" NOT NULL,
    "status" "anchor_status" NOT NULL DEFAULT 'PENDING',
    "item_count" INTEGER NOT NULL DEFAULT 0,
    "gas_used" BIGINT,
    "block_number" BIGINT,
    "error_message" TEXT,
    "created_at" TIMESTAMPTZ(6) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "submitted_at" TIMESTAMPTZ(6),
    "confirmed_at" TIMESTAMPTZ(6),

    CONSTRAINT "anchor_batches_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "anchor_items" (
    "id" UUID NOT NULL,
    "batch_id" UUID NOT NULL,
    "contract_version_id" UUID,
    "appendix_id" UUID,
    "leaf_hash" VARCHAR(66) NOT NULL,
    "merkle_proof" JSONB NOT NULL,
    "position" INTEGER NOT NULL,

    CONSTRAINT "anchor_items_pkey" PRIMARY KEY ("id")
);

-- CreateIndex
CREATE UNIQUE INDEX "users_email_key" ON "users"("email");

-- CreateIndex
CREATE INDEX "user_sessions_user_id_idx" ON "user_sessions"("user_id");

-- CreateIndex
CREATE INDEX "user_sessions_expires_at_idx" ON "user_sessions"("expires_at");

-- CreateIndex
CREATE INDEX "partners_owner_id_idx" ON "partners"("owner_id");

-- CreateIndex
CREATE UNIQUE INDEX "partners_owner_id_email_key" ON "partners"("owner_id", "email");

-- CreateIndex
CREATE UNIQUE INDEX "contracts_code_key" ON "contracts"("code");

-- CreateIndex
CREATE INDEX "contracts_created_by_idx" ON "contracts"("created_by");

-- CreateIndex
CREATE INDEX "contracts_partner_id_idx" ON "contracts"("partner_id");

-- CreateIndex
CREATE INDEX "contracts_status_idx" ON "contracts"("status");

-- CreateIndex
CREATE INDEX "contract_versions_contract_id_idx" ON "contract_versions"("contract_id");

-- CreateIndex
CREATE INDEX "contract_versions_file_hash_idx" ON "contract_versions"("file_hash");

-- CreateIndex
CREATE UNIQUE INDEX "contract_versions_contract_id_version_number_key" ON "contract_versions"("contract_id", "version_number");

-- CreateIndex
CREATE INDEX "appendices_contract_id_idx" ON "appendices"("contract_id");

-- CreateIndex
CREATE INDEX "appendices_file_hash_idx" ON "appendices"("file_hash");

-- CreateIndex
CREATE UNIQUE INDEX "appendices_contract_id_code_key" ON "appendices"("contract_id", "code");

-- CreateIndex
CREATE INDEX "contract_signers_contract_id_idx" ON "contract_signers"("contract_id");

-- CreateIndex
CREATE INDEX "contract_signers_appendix_id_idx" ON "contract_signers"("appendix_id");

-- CreateIndex
CREATE INDEX "contract_signers_user_id_idx" ON "contract_signers"("user_id");

-- CreateIndex
CREATE INDEX "contract_signers_email_idx" ON "contract_signers"("email");

-- CreateIndex
CREATE INDEX "reminders_contract_id_idx" ON "reminders"("contract_id");

-- CreateIndex
CREATE INDEX "reminders_status_scheduled_at_idx" ON "reminders"("status", "scheduled_at");

-- CreateIndex
CREATE INDEX "audit_logs_entity_type_entity_id_idx" ON "audit_logs"("entity_type", "entity_id");

-- CreateIndex
CREATE INDEX "audit_logs_actor_id_idx" ON "audit_logs"("actor_id");

-- CreateIndex
CREATE INDEX "audit_logs_created_at_idx" ON "audit_logs"("created_at");

-- CreateIndex
CREATE UNIQUE INDEX "anchor_batches_tx_hash_key" ON "anchor_batches"("tx_hash");

-- CreateIndex
CREATE INDEX "anchor_batches_strategy_idx" ON "anchor_batches"("strategy");

-- CreateIndex
CREATE INDEX "anchor_batches_status_idx" ON "anchor_batches"("status");

-- CreateIndex
CREATE INDEX "anchor_items_batch_id_idx" ON "anchor_items"("batch_id");

-- CreateIndex
CREATE INDEX "anchor_items_contract_version_id_idx" ON "anchor_items"("contract_version_id");

-- CreateIndex
CREATE INDEX "anchor_items_appendix_id_idx" ON "anchor_items"("appendix_id");

-- AddForeignKey
ALTER TABLE "user_sessions" ADD CONSTRAINT "user_sessions_user_id_fkey" FOREIGN KEY ("user_id") REFERENCES "users"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "partners" ADD CONSTRAINT "partners_owner_id_fkey" FOREIGN KEY ("owner_id") REFERENCES "users"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "contracts" ADD CONSTRAINT "contracts_partner_id_fkey" FOREIGN KEY ("partner_id") REFERENCES "partners"("id") ON DELETE SET NULL ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "contracts" ADD CONSTRAINT "contracts_created_by_fkey" FOREIGN KEY ("created_by") REFERENCES "users"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "contract_versions" ADD CONSTRAINT "contract_versions_contract_id_fkey" FOREIGN KEY ("contract_id") REFERENCES "contracts"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "contract_versions" ADD CONSTRAINT "contract_versions_created_by_fkey" FOREIGN KEY ("created_by") REFERENCES "users"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "appendices" ADD CONSTRAINT "appendices_contract_id_fkey" FOREIGN KEY ("contract_id") REFERENCES "contracts"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "appendices" ADD CONSTRAINT "appendices_created_by_fkey" FOREIGN KEY ("created_by") REFERENCES "users"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "contract_signers" ADD CONSTRAINT "contract_signers_contract_id_fkey" FOREIGN KEY ("contract_id") REFERENCES "contracts"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "contract_signers" ADD CONSTRAINT "contract_signers_appendix_id_fkey" FOREIGN KEY ("appendix_id") REFERENCES "appendices"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "contract_signers" ADD CONSTRAINT "contract_signers_user_id_fkey" FOREIGN KEY ("user_id") REFERENCES "users"("id") ON DELETE SET NULL ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "reminders" ADD CONSTRAINT "reminders_contract_id_fkey" FOREIGN KEY ("contract_id") REFERENCES "contracts"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "audit_logs" ADD CONSTRAINT "audit_logs_actor_id_fkey" FOREIGN KEY ("actor_id") REFERENCES "users"("id") ON DELETE SET NULL ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "anchor_items" ADD CONSTRAINT "anchor_items_batch_id_fkey" FOREIGN KEY ("batch_id") REFERENCES "anchor_batches"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "anchor_items" ADD CONSTRAINT "anchor_items_contract_version_id_fkey" FOREIGN KEY ("contract_version_id") REFERENCES "contract_versions"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "anchor_items" ADD CONSTRAINT "anchor_items_appendix_id_fkey" FOREIGN KEY ("appendix_id") REFERENCES "appendices"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- PostgreSQL checks that cannot be represented by the Prisma schema.
ALTER TABLE "contract_versions"
ADD CONSTRAINT "contract_versions_version_number_positive_check"
CHECK ("version_number" > 0);

ALTER TABLE "anchor_items"
ADD CONSTRAINT "anchor_items_exactly_one_target_check"
CHECK (
    ("contract_version_id" IS NOT NULL AND "appendix_id" IS NULL)
    OR
    ("contract_version_id" IS NULL AND "appendix_id" IS NOT NULL)
);

ALTER TABLE "anchor_items"
ADD CONSTRAINT "anchor_items_position_non_negative_check"
CHECK ("position" >= 0);

ALTER TABLE "reminders"
ADD CONSTRAINT "reminders_attempt_count_non_negative_check"
CHECK ("attempt_count" >= 0);

ALTER TABLE "anchor_batches"
ADD CONSTRAINT "anchor_batches_item_count_non_negative_check"
CHECK ("item_count" >= 0);
