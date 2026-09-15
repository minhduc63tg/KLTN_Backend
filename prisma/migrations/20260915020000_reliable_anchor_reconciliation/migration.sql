ALTER TABLE "anchor_batches"
ADD COLUMN "network_key" VARCHAR(100),
ADD COLUMN "chain_id" BIGINT,
ADD COLUMN "contract_address" VARCHAR(42),
ADD COLUMN "deployment_id" VARCHAR(200),
ADD COLUMN "executor_address" VARCHAR(42),
ADD COLUMN "wallet_nonce" BIGINT,
ADD COLUMN "on_chain_batch_id" BIGINT,
ADD COLUMN "required_confirmations" INTEGER NOT NULL DEFAULT 1,
ADD COLUMN "observed_confirmations" INTEGER NOT NULL DEFAULT 0,
ADD COLUMN "block_hash" VARCHAR(66),
ADD COLUMN "failure_code" VARCHAR(100),
ADD COLUMN "reconciliation_attempts" INTEGER NOT NULL DEFAULT 0,
ADD COLUMN "processing_token" VARCHAR(64),
ADD COLUMN "processing_locked_until" TIMESTAMPTZ(6),
ADD COLUMN "broadcast_at" TIMESTAMPTZ(6),
ADD COLUMN "last_checked_at" TIMESTAMPTZ(6),
ADD COLUMN "next_check_at" TIMESTAMPTZ(6);

CREATE INDEX "anchor_batches_status_next_check_at_idx"
ON "anchor_batches"("status", "next_check_at");

CREATE INDEX "anchor_batches_processing_locked_until_idx"
ON "anchor_batches"("processing_locked_until");

CREATE INDEX "anchor_batches_chain_id_contract_address_idx"
ON "anchor_batches"("chain_id", "contract_address");

CREATE UNIQUE INDEX "anchor_batches_chain_executor_nonce_key"
ON "anchor_batches"("chain_id", "executor_address", "wallet_nonce")
WHERE "chain_id" IS NOT NULL
  AND "executor_address" IS NOT NULL
  AND "wallet_nonce" IS NOT NULL;

ALTER TABLE "anchor_batches"
ADD CONSTRAINT "anchor_batches_reconciliation_counters_check"
CHECK (
    "required_confirmations" > 0
    AND "observed_confirmations" >= 0
    AND "reconciliation_attempts" >= 0
    AND ("wallet_nonce" IS NULL OR "wallet_nonce" >= 0)
    AND ("on_chain_batch_id" IS NULL OR "on_chain_batch_id" >= 0)
);

ALTER TABLE "anchor_batches"
ADD CONSTRAINT "anchor_batches_evm_metadata_format_check"
CHECK (
    ("contract_address" IS NULL OR "contract_address" ~ '^0x[0-9a-fA-F]{40}$')
    AND ("executor_address" IS NULL OR "executor_address" ~ '^0x[0-9a-fA-F]{40}$')
    AND ("block_hash" IS NULL OR "block_hash" ~ '^0x[0-9a-fA-F]{64}$')
);
