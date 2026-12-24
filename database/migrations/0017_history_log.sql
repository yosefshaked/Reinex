-- 0017_history_log
--
-- The change history becomes the system's general entity history (owner decision 2026-12-22):
--   - money_change_history is renamed history_log: audit_log records who did what for usage and
--     terms-of-use review, with no student data; history_log holds the detailed history of
--     entities, for the system itself, written only by triggers and never expired;
--   - the columns become generic: entity_table / entity_id (the changed row) and related_ids (the
--     lessons, students and client profiles the change belongs to, before and after it), instead
--     of one foreign key column per tracked table;
--   - "who changed" is mandatory: changed_by (a user) or changed_by_system (a code for a change the
--     system made by itself), exactly one of them. Existing rows that recorded no user get the
--     code 'unrecorded': an actor that was never recorded cannot be filled in afterwards;
--   - request_id groups the rows one API request wrote.
--
-- The old triggers and record_money_change are dropped; setup-sql.js creates record_history and
-- the triggers on the tracked tables.
--
-- Safe to run more than once. On an existing database run this file first and
-- database/setup-sql.js after it. A new database needs only setup-sql.js.

BEGIN;

CREATE TABLE IF NOT EXISTS public.schema_migrations (
  version text PRIMARY KEY,
  applied_at timestamptz NOT NULL DEFAULT now()
);
ALTER TABLE public.schema_migrations ENABLE ROW LEVEL SECURITY;

DROP TRIGGER IF EXISTS trg_lesson_participants_money_change ON public.lesson_participants;
DROP TRIGGER IF EXISTS trg_hmo_authorizations_money_change ON public.hmo_authorizations;
DROP TRIGGER IF EXISTS trg_client_settings_history_money_change ON public.client_settings_history;
DROP FUNCTION IF EXISTS public.record_money_change();

DO $$
BEGIN
  IF to_regclass('public.money_change_history') IS NULL THEN
    RETURN;
  END IF;
  IF to_regclass('public.history_log') IS NOT NULL THEN
    RAISE EXCEPTION 'Both money_change_history and history_log exist; resolve by hand before running 0017.';
  END IF;

  ALTER TABLE public.money_change_history RENAME TO history_log;
  ALTER TABLE public.history_log RENAME COLUMN source_table TO entity_table;
  ALTER TABLE public.history_log RENAME COLUMN source_id TO entity_id;
  ALTER TABLE public.history_log DROP CONSTRAINT IF EXISTS money_change_history_source_table_check;
  ALTER TABLE public.history_log DROP CONSTRAINT IF EXISTS money_change_history_operation_check;
  ALTER TABLE public.history_log RENAME CONSTRAINT money_change_history_pkey TO history_log_pkey;
  ALTER TABLE public.history_log RENAME CONSTRAINT money_change_history_org_id_fkey TO history_log_org_id_fkey;

  ALTER TABLE public.history_log
    ADD COLUMN related_ids uuid[] NOT NULL DEFAULT '{}',
    ADD COLUMN changed_by_system text NULL,
    ADD COLUMN request_id text NULL;

  -- The lessons, students and client profiles of each existing row, from its own values.
  UPDATE public.history_log AS h
  SET related_ids = COALESCE((
    SELECT array_agg(DISTINCT v::uuid)
    FROM (
      SELECT h.old_values ->> k AS v FROM unnest(ARRAY['lesson_instance_id', 'student_id', 'client_profile_id']) AS k
      UNION ALL
      SELECT h.new_values ->> k FROM unnest(ARRAY['lesson_instance_id', 'student_id', 'client_profile_id']) AS k
      UNION ALL
      SELECT h.client_profile_id::text
    ) AS ids
    WHERE v IS NOT NULL AND v <> ''
  ), '{}');

  UPDATE public.history_log SET changed_by_system = 'unrecorded' WHERE changed_by IS NULL;

  DROP INDEX IF EXISTS public.money_change_history_participant_idx;
  DROP INDEX IF EXISTS public.money_change_history_authorization_idx;
  DROP INDEX IF EXISTS public.money_change_history_client_idx;
  DROP INDEX IF EXISTS public.money_change_history_source_idx;
  ALTER TABLE public.history_log
    DROP COLUMN lesson_participant_id,
    DROP COLUMN hmo_authorization_id,
    DROP COLUMN client_profile_id;
END $$;

DO $$
BEGIN
  IF to_regclass('public.history_log') IS NULL THEN
    RETURN;
  END IF;
  ALTER TABLE public.history_log DROP CONSTRAINT IF EXISTS history_log_actor_check;
  ALTER TABLE public.history_log
    ADD CONSTRAINT history_log_actor_check CHECK (num_nonnulls(changed_by, changed_by_system) = 1);
END $$;

INSERT INTO public.schema_migrations (version)
VALUES ('0017_history_log')
ON CONFLICT (version) DO NOTHING;

COMMIT;
