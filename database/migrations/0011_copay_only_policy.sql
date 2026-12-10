-- 0011_copay_only_policy
--
-- The HMO non-attendance billing policy value 'hmo_coverage' ("לפי פיצול גורם מממן": a no-show of a
-- covered student was charged the copay and claimed from the fund) is replaced by 'copay_only': the
-- student pays only the copay, and nothing is claimed (stage 7, plan rule 10, owner decision
-- 2026-12-08: a no-show or a cancellation is never submitted to the fund and never takes a slot).
-- Every stored version with 'hmo_coverage' becomes 'copay_only', on the same effective date.
--
-- Safe to run more than once. On an existing database run this file first and
-- database/setup-sql.js after it. A new database needs only setup-sql.js.

BEGIN;

CREATE TABLE IF NOT EXISTS public.schema_migrations (
  version text PRIMARY KEY,
  applied_at timestamptz NOT NULL DEFAULT now()
);
ALTER TABLE public.schema_migrations ENABLE ROW LEVEL SECURITY;

UPDATE public."SettingsHistory"
SET settings_value = '"copay_only"'::jsonb
WHERE key = 'hmo_non_attendance_billing_policy'
  AND settings_value IN ('"hmo_coverage"'::jsonb, '"\"hmo_coverage\""'::jsonb);

INSERT INTO public.schema_migrations (version)
VALUES ('0011_copay_only_policy')
ON CONFLICT (version) DO NOTHING;

COMMIT;
