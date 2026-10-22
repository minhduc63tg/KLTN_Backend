BEGIN;
SET LOCAL lock_timeout = '10s';
CREATE TABLE "guest_document_accesses" (
  "id" UUID NOT NULL,
  "artifact_id" UUID NOT NULL,
  "signer_id" UUID NOT NULL,
  "recipient_email" VARCHAR(320) NOT NULL,
  "otp_hash" VARCHAR(64),
  "otp_expires_at" TIMESTAMPTZ(6),
  "otp_attempt_count" INTEGER NOT NULL DEFAULT 0,
  "otp_last_sent_at" TIMESTAMPTZ(6),
  "access_version" INTEGER NOT NULL DEFAULT 1,
  "last_email_queued_at" TIMESTAMPTZ(6),
  "created_at" TIMESTAMPTZ(6) NOT NULL DEFAULT CURRENT_TIMESTAMP,
  "updated_at" TIMESTAMPTZ(6) NOT NULL,
  CONSTRAINT "guest_document_accesses_pkey" PRIMARY KEY ("id"),
  CONSTRAINT "guest_document_accesses_artifact_id_fkey" FOREIGN KEY ("artifact_id") REFERENCES "final_signed_artifacts"("id") ON DELETE CASCADE,
  CONSTRAINT "guest_document_accesses_signer_id_fkey" FOREIGN KEY ("signer_id") REFERENCES "contract_signers"("id") ON DELETE CASCADE,
  CONSTRAINT "guest_document_accesses_counters_check" CHECK ("otp_attempt_count" >= 0 AND "access_version" > 0),
  CONSTRAINT "guest_document_accesses_email_check" CHECK ("recipient_email" = lower("recipient_email"))
);
CREATE UNIQUE INDEX "guest_document_accesses_artifact_id_signer_id_key" ON "guest_document_accesses"("artifact_id", "signer_id");
CREATE INDEX "guest_document_accesses_signer_id_idx" ON "guest_document_accesses"("signer_id");

-- Historical PDFs are opt-in via the owner's new send action, not a mass email blast.
-- Future artifact-created events are consumed by the normal notification worker.
INSERT INTO "notification_events" ("event_id")
SELECT "id" FROM "audit_logs" WHERE "action" = 'FINAL_SIGNED_ARTIFACT_CREATED'
ON CONFLICT DO NOTHING;
COMMIT;
