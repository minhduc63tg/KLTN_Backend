-- Freeze the exact contract version that enters the signing workflow.
ALTER TABLE "contracts"
ADD COLUMN "signing_version_id" UUID;

-- Preserve legacy signing records by selecting the latest version that existed
-- before this invariant was introduced.
UPDATE "contracts" AS contract
SET "signing_version_id" = (
    SELECT version."id"
    FROM "contract_versions" AS version
    WHERE version."contract_id" = contract."id"
    ORDER BY version."version_number" DESC
    LIMIT 1
)
WHERE contract."status" IN (
    'PENDING_SIGNATURE',
    'PARTIALLY_SIGNED',
    'SIGNED',
    'ACTIVE',
    'EXPIRED',
    'ARCHIVED'
);

DO $$
BEGIN
    IF EXISTS (
        SELECT 1
        FROM "contracts"
        WHERE "status" IN (
            'PENDING_SIGNATURE',
            'PARTIALLY_SIGNED',
            'SIGNED',
            'ACTIVE',
            'EXPIRED',
            'ARCHIVED'
        )
        AND "signing_version_id" IS NULL
    ) THEN
        RAISE EXCEPTION
            'Cannot freeze legacy signing contracts because at least one has no contract version';
    END IF;
END
$$;

CREATE UNIQUE INDEX "contracts_signing_version_id_key"
ON "contracts"("signing_version_id");

ALTER TABLE "contracts"
ADD CONSTRAINT "contracts_signing_version_id_fkey"
FOREIGN KEY ("signing_version_id")
REFERENCES "contract_versions"("id")
ON DELETE RESTRICT
ON UPDATE CASCADE;

ALTER TABLE "contracts"
ADD CONSTRAINT "contracts_signing_version_state_check"
CHECK (
    ("status" <> 'DRAFT' OR "signing_version_id" IS NULL)
    AND (
        "status" NOT IN (
            'PENDING_SIGNATURE',
            'PARTIALLY_SIGNED',
            'SIGNED',
            'ACTIVE',
            'EXPIRED',
            'ARCHIVED'
        )
        OR "signing_version_id" IS NOT NULL
    )
);
