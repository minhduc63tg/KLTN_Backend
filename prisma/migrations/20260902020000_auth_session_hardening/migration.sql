-- Keep account emails normalized so the unique constraint cannot be bypassed by casing.
ALTER TABLE "users"
ADD CONSTRAINT "users_email_lowercase_check"
CHECK ("email" = LOWER("email"));

-- Supports active-session queries used by logout-all and account security flows.
CREATE INDEX "user_sessions_user_id_revoked_at_idx"
ON "user_sessions"("user_id", "revoked_at");
