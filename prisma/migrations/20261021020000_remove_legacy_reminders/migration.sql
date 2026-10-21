BEGIN;

SET LOCAL lock_timeout = '10s';
SET LOCAL statement_timeout = '30s';

-- The legacy queue is unused. Refuse to discard data on any environment where
-- it was populated, and hold the lock until commit to prevent a concurrent insert.
LOCK TABLE "public"."reminders" IN ACCESS EXCLUSIVE MODE;

DO $$
BEGIN
  IF EXISTS (SELECT 1 FROM "public"."reminders") THEN
    RAISE EXCEPTION 'Cannot remove legacy reminders: the table contains data. Export or migrate those records before retrying.'
      USING ERRCODE = '23514';
  END IF;
END
$$;

-- Deliberately omit CASCADE: unexpected external dependencies must block removal.
DROP TABLE "public"."reminders";
DROP TYPE "public"."reminder_type";

-- Keep reminder_status: notifications.status still uses this enum.
COMMIT;
