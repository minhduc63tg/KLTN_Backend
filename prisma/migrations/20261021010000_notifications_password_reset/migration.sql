ALTER TABLE "contract_signers" ADD COLUMN "last_reminder_at" TIMESTAMPTZ(6);

CREATE TABLE "password_reset_tokens" (
  "id" UUID NOT NULL,
  "user_id" UUID NOT NULL,
  "token_hash" VARCHAR(64) NOT NULL,
  "credential_hash" VARCHAR(64) NOT NULL,
  "expires_at" TIMESTAMPTZ(6) NOT NULL,
  "used_at" TIMESTAMPTZ(6),
  "created_at" TIMESTAMPTZ(6) NOT NULL DEFAULT CURRENT_TIMESTAMP,
  CONSTRAINT "password_reset_tokens_pkey" PRIMARY KEY ("id"),
  CONSTRAINT "password_reset_tokens_user_id_fkey" FOREIGN KEY ("user_id") REFERENCES "users"("id") ON DELETE CASCADE ON UPDATE CASCADE
);
CREATE UNIQUE INDEX "password_reset_tokens_user_id_key" ON "password_reset_tokens"("user_id");
CREATE UNIQUE INDEX "password_reset_tokens_token_hash_key" ON "password_reset_tokens"("token_hash");
CREATE INDEX "password_reset_tokens_expires_at_idx" ON "password_reset_tokens"("expires_at");

CREATE TABLE "request_throttles" (
  "key" VARCHAR(160) NOT NULL,
  "count" INTEGER NOT NULL DEFAULT 1,
  "expires_at" TIMESTAMPTZ(6) NOT NULL,
  CONSTRAINT "request_throttles_pkey" PRIMARY KEY ("key")
);
CREATE INDEX "request_throttles_expires_at_idx" ON "request_throttles"("expires_at");

CREATE TABLE "notifications" (
  "id" UUID NOT NULL,
  "dedupe_key" VARCHAR(250) NOT NULL,
  "type" VARCHAR(50) NOT NULL CHECK ("type" IN ('SIGNING_REMINDER', 'SIGNING_COMPLETED', 'DOCUMENT_EXPIRED')),
  "user_id" UUID,
  "recipient_email" VARCHAR(320) NOT NULL,
  "contract_id" UUID NOT NULL,
  "appendix_id" UUID,
  "signer_id" UUID,
  "title" VARCHAR(700) NOT NULL,
  "body" TEXT NOT NULL,
  "action_path" VARCHAR(500),
  "status" "reminder_status" NOT NULL DEFAULT 'PENDING',
  "attempt_count" INTEGER NOT NULL DEFAULT 0,
  "scheduled_at" TIMESTAMPTZ(6) NOT NULL DEFAULT CURRENT_TIMESTAMP,
  "sent_at" TIMESTAMPTZ(6),
  "read_at" TIMESTAMPTZ(6),
  "lock_token" VARCHAR(64),
  "locked_until" TIMESTAMPTZ(6),
  "created_at" TIMESTAMPTZ(6) NOT NULL DEFAULT CURRENT_TIMESTAMP,
  CONSTRAINT "notifications_pkey" PRIMARY KEY ("id"),
  CONSTRAINT "notifications_user_id_fkey" FOREIGN KEY ("user_id") REFERENCES "users"("id") ON DELETE CASCADE ON UPDATE CASCADE,
  CONSTRAINT "notifications_contract_id_fkey" FOREIGN KEY ("contract_id") REFERENCES "contracts"("id") ON DELETE CASCADE ON UPDATE CASCADE,
  CONSTRAINT "notifications_appendix_id_fkey" FOREIGN KEY ("appendix_id") REFERENCES "appendices"("id") ON DELETE CASCADE ON UPDATE CASCADE,
  CONSTRAINT "notifications_signer_id_fkey" FOREIGN KEY ("signer_id") REFERENCES "contract_signers"("id") ON DELETE CASCADE ON UPDATE CASCADE
);
CREATE UNIQUE INDEX "notifications_dedupe_key_key" ON "notifications"("dedupe_key");
CREATE INDEX "notifications_user_id_read_at_created_at_idx" ON "notifications"("user_id", "read_at", "created_at");
CREATE INDEX "notifications_status_scheduled_at_locked_until_idx" ON "notifications"("status", "scheduled_at", "locked_until");
CREATE INDEX "notifications_signer_id_created_at_idx" ON "notifications"("signer_id", "created_at");

CREATE TABLE "notification_events" (
  "event_id" UUID NOT NULL,
  "created_at" TIMESTAMPTZ(6) NOT NULL DEFAULT CURRENT_TIMESTAMP,
  CONSTRAINT "notification_events_pkey" PRIMARY KEY ("event_id"),
  CONSTRAINT "notification_events_event_id_fkey" FOREIGN KEY ("event_id") REFERENCES "audit_logs"("id") ON DELETE CASCADE ON UPDATE CASCADE
);
-- Existing history must not trigger a burst of completion/expiry emails on rollout.
-- New events remain discoverable across crashes without an unsafe timestamp cursor.
INSERT INTO "notification_events" ("event_id")
SELECT "id" FROM "audit_logs" WHERE "action" IN ('SIGNER_SIGNED', 'SIGNING_EXPIRED', 'DOCUMENT_EXPIRED');
