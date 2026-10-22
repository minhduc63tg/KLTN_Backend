BEGIN;
SET LOCAL lock_timeout = '10s';
ALTER TABLE "anchor_batches"
  ADD COLUMN "signed_transaction" TEXT,
  ADD COLUMN "transaction_history" JSONB NOT NULL DEFAULT '[]',
  ADD COLUMN "missing_checks" INTEGER NOT NULL DEFAULT 0,
  ADD COLUMN "rebroadcast_attempts" INTEGER NOT NULL DEFAULT 0,
  ADD COLUMN "last_broadcast_attempt_at" TIMESTAMPTZ(6),
  ADD COLUMN "monitor_until" TIMESTAMPTZ(6),
  ADD COLUMN "last_reorg_at" TIMESTAMPTZ(6),
  ADD COLUMN "reorg_count" INTEGER NOT NULL DEFAULT 0;
CREATE INDEX "anchor_batches_chain_id_executor_address_wallet_nonce_idx"
  ON "anchor_batches"("chain_id", "executor_address", "wallet_nonce");
UPDATE "anchor_batches" SET "monitor_until" = NOW() + INTERVAL '24 hours',
  "next_check_at" = NOW() WHERE "status" = 'CONFIRMED';
COMMIT;
