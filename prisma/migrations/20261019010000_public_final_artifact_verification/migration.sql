BEGIN;

ALTER TABLE "public_verifications" ADD COLUMN "final_artifact_id" UUID;

CREATE UNIQUE INDEX "public_verifications_final_artifact_id_key"
ON "public_verifications"("final_artifact_id");

ALTER TABLE "public_verifications"
ADD CONSTRAINT "public_verifications_final_artifact_id_fkey"
FOREIGN KEY ("final_artifact_id") REFERENCES "final_signed_artifacts"("id")
ON DELETE CASCADE ON UPDATE CASCADE;

ALTER TABLE "public_verifications"
DROP CONSTRAINT "public_verifications_exactly_one_target_check";

ALTER TABLE "public_verifications"
ADD CONSTRAINT "public_verifications_exactly_one_target_check"
CHECK (num_nonnulls("contract_version_id", "appendix_id", "final_artifact_id") = 1);

COMMIT;
