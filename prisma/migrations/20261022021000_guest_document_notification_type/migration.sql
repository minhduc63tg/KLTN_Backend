BEGIN;
SET LOCAL lock_timeout = '10s';
-- Extend the existing domain check; retain all previous notification types.
ALTER TABLE "notifications" DROP CONSTRAINT "notifications_type_check";
ALTER TABLE "notifications" ADD CONSTRAINT "notifications_type_check"
  CHECK ("type" IN ('SIGNING_REMINDER', 'SIGNING_COMPLETED', 'DOCUMENT_EXPIRED', 'GUEST_DOCUMENT_READY'));
COMMIT;
