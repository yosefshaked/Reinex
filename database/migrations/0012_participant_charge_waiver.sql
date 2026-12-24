-- 0012_participant_charge_waiver
--
-- The waiver ("ביטול גבייה") becomes one fact on the participant (stage 7, #57): the columns
-- charge_waived_at, charge_waiver_reason and charge_waived_by on lesson_participants. Billing, the
-- ledger and pay read them. Each participant with a row in grace_cancellation_requests gets its
-- latest one copied here, and then grace_cancellation_requests is dropped (owner decision
-- 2026-12-13: an old path is removed as soon as its replacement lands). On a database without that
-- table the copy and the drop are skipped.
--
-- Safe to run more than once. On an existing database run this file first and
-- database/setup-sql.js after it. A new database needs only setup-sql.js.

BEGIN;

CREATE TABLE IF NOT EXISTS public.schema_migrations (
  version text PRIMARY KEY,
  applied_at timestamptz NOT NULL DEFAULT now()
);
ALTER TABLE public.schema_migrations ENABLE ROW LEVEL SECURITY;

ALTER TABLE public.lesson_participants
  ADD COLUMN IF NOT EXISTS charge_waived_at timestamptz NULL,
  ADD COLUMN IF NOT EXISTS charge_waiver_reason text NULL,
  ADD COLUMN IF NOT EXISTS charge_waived_by uuid NULL REFERENCES auth.users(id) ON DELETE SET NULL;

DO $$
BEGIN
  IF to_regclass('public.grace_cancellation_requests') IS NOT NULL THEN
    UPDATE public.lesson_participants AS lp
    SET charge_waived_at = g.created_at,
        charge_waiver_reason = g.reason,
        charge_waived_by = g.created_by
    FROM (
      SELECT DISTINCT ON (lesson_participant_id) lesson_participant_id, created_at, reason, created_by
      FROM public.grace_cancellation_requests
      ORDER BY lesson_participant_id, created_at DESC
    ) AS g
    WHERE lp.id = g.lesson_participant_id
      AND lp.charge_waived_at IS NULL;

    DROP TABLE public.grace_cancellation_requests;
  END IF;
END $$;

INSERT INTO public.schema_migrations (version)
VALUES ('0012_participant_charge_waiver')
ON CONFLICT (version) DO NOTHING;

COMMIT;
