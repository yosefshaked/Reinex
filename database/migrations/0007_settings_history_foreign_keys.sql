-- 0007_settings_history_foreign_keys
--
-- "SettingsHistory" had no foreign keys: "created_by" could name a user that no longer exists, and
-- a version of the whole organisation used the made-up employee id 00000000-0000-0000-0000-000000000000
-- so that one unique index could cover organisation and employee versions. Stage 7 of
-- docs/plans/finance/student-billing-live.md, S1.
--
--   1. "employee_id" becomes NULL for a version of the whole organisation (no default, nullable),
--      and the all-zero value becomes NULL.
--   2. The unique index becomes (org_id, key, employee_id, effective_date) NULLS NOT DISTINCT
--      (Postgres 15+), so two organisation versions of a key on one date still collide.
--   3. "employee_id" references "Employees" (no action on delete, as "RateHistory": an employee is
--      disabled, not deleted, and the org purge removes these rows first). A version whose employee
--      does not exist stops the migration, so nobody's setting disappears silently.
--   4. "created_by" references auth.users with ON DELETE SET NULL. A version whose author no longer
--      exists keeps its value and loses only the author.
--
-- Safe to run more than once. On an existing database run this file first and
-- database/setup-sql.js after it. A new database needs only setup-sql.js.

BEGIN;

CREATE TABLE IF NOT EXISTS public.schema_migrations (
  version text PRIMARY KEY,
  applied_at timestamptz NOT NULL DEFAULT now()
);
ALTER TABLE public.schema_migrations ENABLE ROW LEVEL SECURITY;

-- 1. A version of the whole organisation has no employee -----------------------------------------

ALTER TABLE public."SettingsHistory" ALTER COLUMN "employee_id" DROP DEFAULT;
ALTER TABLE public."SettingsHistory" ALTER COLUMN "employee_id" DROP NOT NULL;

UPDATE public."SettingsHistory"
SET "employee_id" = NULL
WHERE "employee_id" = '00000000-0000-0000-0000-000000000000';

-- 2. One version per org, key, employee (or none) and date ---------------------------------------

DROP INDEX IF EXISTS public.settings_history_org_key_employee_effective_date_uidx;

CREATE UNIQUE INDEX IF NOT EXISTS settings_history_version_uidx
  ON public."SettingsHistory" ("org_id", "key", "employee_id", "effective_date") NULLS NOT DISTINCT;

-- 3 + 4. Foreign keys ---------------------------------------------------------------------------

DO $$
DECLARE
  orphan_count integer;
BEGIN
  SELECT count(*) INTO orphan_count
  FROM public."SettingsHistory" h
  WHERE h."employee_id" IS NOT NULL
    AND NOT EXISTS (SELECT 1 FROM public."Employees" e WHERE e."id" = h."employee_id");
  IF orphan_count > 0 THEN
    RAISE EXCEPTION '0007: % "SettingsHistory" version(s) name an employee that does not exist; resolve them first', orphan_count;
  END IF;

  IF NOT EXISTS (SELECT 1 FROM pg_constraint WHERE conname = 'SettingsHistory_employee_id_fkey') THEN
    ALTER TABLE public."SettingsHistory"
      ADD CONSTRAINT "SettingsHistory_employee_id_fkey"
      FOREIGN KEY ("employee_id") REFERENCES public."Employees"("id");
  END IF;

  UPDATE public."SettingsHistory" h
  SET "created_by" = NULL
  WHERE h."created_by" IS NOT NULL
    AND NOT EXISTS (SELECT 1 FROM auth.users u WHERE u."id" = h."created_by");

  IF NOT EXISTS (SELECT 1 FROM pg_constraint WHERE conname = 'SettingsHistory_created_by_fkey') THEN
    ALTER TABLE public."SettingsHistory"
      ADD CONSTRAINT "SettingsHistory_created_by_fkey"
      FOREIGN KEY ("created_by") REFERENCES auth.users("id") ON DELETE SET NULL;
  END IF;
END $$;

INSERT INTO public.schema_migrations (version)
VALUES ('0007_settings_history_foreign_keys')
ON CONFLICT (version) DO NOTHING;

COMMIT;
