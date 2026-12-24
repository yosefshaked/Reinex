-- 0019_hmo_authorization_start_date
--
-- Owner decision 2026-12-22: an HMO authorization needs a start date. Without one the live engine
-- counted every earlier lesson of the student in the service, also lessons paid privately before
-- the authorization was entered, as using its slots, so its first lesson was charged as after the
-- quota. An authorization saved without a start date gets the local day (Asia/Jerusalem) it was
-- created on, and the column becomes NOT NULL.
--
-- Safe to run more than once. On an existing database run this file first and
-- database/setup-sql.js after it. A new database needs only setup-sql.js.

BEGIN;

CREATE TABLE IF NOT EXISTS public.schema_migrations (
  version text PRIMARY KEY,
  applied_at timestamptz NOT NULL DEFAULT now()
);
ALTER TABLE public.schema_migrations ENABLE ROW LEVEL SECURITY;

-- history_log records the change with this actor (record_history reads reinex.actor).
SELECT set_config('reinex.actor', 'system:migration_0019', true);
UPDATE public.hmo_authorizations
SET valid_from = (created_at AT TIME ZONE 'Asia/Jerusalem')::date
WHERE valid_from IS NULL;

ALTER TABLE public.hmo_authorizations ALTER COLUMN valid_from SET NOT NULL;

INSERT INTO public.schema_migrations (version)
VALUES ('0019_hmo_authorization_start_date')
ON CONFLICT (version) DO NOTHING;

COMMIT;
