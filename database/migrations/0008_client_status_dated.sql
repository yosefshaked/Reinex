-- 0008_client_status_dated
--
-- A client's status was one boolean, client_profiles.is_active: a suspension from a future date
-- made the client inactive at once, and nothing recorded when. The status is now dated, in
-- client_settings_history (key 'status', "active" or "inactive" from an effective date; no version
-- means active). Stage 7 of docs/plans/finance/student-billing-live.md, S2.
--
--   1. client_settings_history is created (database/setup-sql.js holds the same definition, with
--      its RLS policies, grants, the client_status_today view and set_client_profile_status).
--   2. Each profile inactive today gets an opening "inactive" version from 2000-01-01, noted as
--      carried over from the old column; no suspension date is invented.
--   3. client_profiles.is_active and its index are dropped.
--
-- Safe to run more than once. On an existing database run this file first and
-- database/setup-sql.js after it. A new database needs only setup-sql.js.

BEGIN;

CREATE TABLE IF NOT EXISTS public.schema_migrations (
  version text PRIMARY KEY,
  applied_at timestamptz NOT NULL DEFAULT now()
);
ALTER TABLE public.schema_migrations ENABLE ROW LEVEL SECURITY;

-- 1. The table ---------------------------------------------------------------------------------

CREATE TABLE IF NOT EXISTS public.client_settings_history (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  org_id uuid NOT NULL REFERENCES public.organizations(id),
  client_profile_id uuid NOT NULL REFERENCES public.client_profiles(id) ON DELETE CASCADE,
  setting_key text NOT NULL,
  effective_date date NOT NULL,
  settings_value jsonb NOT NULL,
  notes text NULL,
  created_by uuid NULL REFERENCES auth.users(id) ON DELETE SET NULL,
  created_at timestamptz NOT NULL DEFAULT now(),
  CONSTRAINT client_settings_history_key_check CHECK (setting_key IN ('status')),
  CONSTRAINT client_settings_history_status_check CHECK (
    setting_key <> 'status' OR settings_value IN ('"active"'::jsonb, '"inactive"'::jsonb)
  )
);

CREATE UNIQUE INDEX IF NOT EXISTS client_settings_history_version_uidx
  ON public.client_settings_history (org_id, client_profile_id, setting_key, effective_date);

ALTER TABLE public.client_settings_history ENABLE ROW LEVEL SECURITY;

-- 2 + 3. Opening versions, then the column goes (only while it still exists) -------------------

DO $$
BEGIN
  IF EXISTS (
    SELECT 1 FROM information_schema.columns
    WHERE table_schema = 'public' AND table_name = 'client_profiles' AND column_name = 'is_active'
  ) THEN
    INSERT INTO public.client_settings_history
      (org_id, client_profile_id, setting_key, effective_date, settings_value, notes)
    SELECT cp.org_id, cp.id, 'status', DATE '2000-01-01', '"inactive"'::jsonb,
      'הועבר מהעמודה client_profiles.is_active'
    FROM public.client_profiles AS cp
    WHERE cp.is_active = false
    ON CONFLICT (org_id, client_profile_id, setting_key, effective_date) DO NOTHING;

    DROP INDEX IF EXISTS public.client_profiles_is_active_idx;
    ALTER TABLE public.client_profiles DROP COLUMN is_active;
  END IF;
END $$;

INSERT INTO public.schema_migrations (version)
VALUES ('0008_client_status_dated')
ON CONFLICT (version) DO NOTHING;

COMMIT;
