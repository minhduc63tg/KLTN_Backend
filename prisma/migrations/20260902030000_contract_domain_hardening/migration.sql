-- Normalize business identifiers and emails at the database boundary.
ALTER TABLE "partners"
ADD CONSTRAINT "partners_email_lowercase_check"
CHECK ("email" IS NULL OR "email" = LOWER("email"));

ALTER TABLE "contracts"
ADD CONSTRAINT "contracts_code_uppercase_check"
CHECK ("code" = UPPER("code"));

ALTER TABLE "appendices"
ADD CONSTRAINT "appendices_code_uppercase_check"
CHECK ("code" = UPPER("code"));

-- Prevent invalid business-date ranges even for writes outside Prisma.
ALTER TABLE "contracts"
ADD CONSTRAINT "contracts_date_range_check"
CHECK (
    "effective_date" IS NULL
    OR "expiry_date" IS NULL
    OR "expiry_date" >= "effective_date"
);

-- Hashes use one canonical 0x-prefixed lowercase SHA-256 representation.
ALTER TABLE "contract_versions"
ADD CONSTRAINT "contract_versions_file_hash_format_check"
CHECK ("file_hash" ~ '^0x[0-9a-f]{64}$');

ALTER TABLE "appendices"
ADD CONSTRAINT "appendices_file_hash_format_check"
CHECK ("file_hash" ~ '^0x[0-9a-f]{64}$');
