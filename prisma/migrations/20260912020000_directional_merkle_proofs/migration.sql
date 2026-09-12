-- Old proofs stored sibling hashes without their left/right direction. The
-- previous builder also produced incomplete proofs for batches larger than two
-- items, so refuse to rewrite those silently.
DO $$
BEGIN
    IF EXISTS (
        SELECT 1
        FROM "anchor_items" AS anchor_item
        INNER JOIN "anchor_batches" AS batch
            ON batch."id" = anchor_item."batch_id"
        WHERE batch."item_count" > 2
          AND jsonb_typeof(anchor_item."merkle_proof") = 'array'
          AND jsonb_array_length(anchor_item."merkle_proof") > 0
          AND jsonb_typeof(anchor_item."merkle_proof" -> 0) = 'string'
    ) THEN
        RAISE EXCEPTION
            'Cannot safely migrate legacy Merkle proofs for batches larger than two items';
    END IF;
END
$$;

-- For legacy one/two-item batches, direction is deterministic from the
-- original leaf position at each proof level.
UPDATE "anchor_items" AS anchor_item
SET "merkle_proof" = (
    SELECT jsonb_agg(
        jsonb_build_object(
            'hash',
            CASE
                WHEN proof.value LIKE '0x%' THEN lower(proof.value)
                ELSE '0x' || lower(proof.value)
            END,
            'position',
            CASE
                WHEN (
                    (
                        anchor_item."position"
                        >> (proof.step_number::integer - 1)
                    )
                    & 1
                ) = 0 THEN 'right'
                ELSE 'left'
            END
        )
        ORDER BY proof.step_number
    )
    FROM jsonb_array_elements_text(anchor_item."merkle_proof")
        WITH ORDINALITY AS proof(value, step_number)
)
WHERE jsonb_typeof(anchor_item."merkle_proof") = 'array'
  AND jsonb_array_length(anchor_item."merkle_proof") > 0
  AND jsonb_typeof(anchor_item."merkle_proof" -> 0) = 'string';

ALTER TABLE "anchor_items"
ADD CONSTRAINT "anchor_items_merkle_proof_array_check"
CHECK (jsonb_typeof("merkle_proof") = 'array');
