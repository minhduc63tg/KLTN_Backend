BEGIN;
SET LOCAL lock_timeout = '10s';
ALTER TABLE "anchor_batches" ADD COLUMN "chain_instance_id" VARCHAR(66);
CREATE INDEX "anchor_batches_chain_id_chain_instance_id_executor_address_idx"
  ON "anchor_batches"("chain_id", "chain_instance_id", "executor_address", "wallet_nonce");
-- Do not guess the node instance for historical records, rewrite their hashes,
-- clear signatures or turn missing local evidence into confirmed evidence.
COMMIT;
