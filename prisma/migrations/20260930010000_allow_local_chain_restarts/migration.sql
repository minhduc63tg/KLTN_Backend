-- A local Hardhat chain may restart with the same chain ID, wallet and nonce.
-- Transaction hashes can also recur across independent chain histories.
-- Neither value identifies a transaction uniquely across those histories.
DROP INDEX IF EXISTS "anchor_batches_chain_executor_nonce_key";
DROP INDEX IF EXISTS "anchor_batches_tx_hash_key";

CREATE INDEX "anchor_batches_tx_hash_idx" ON "anchor_batches"("tx_hash");
