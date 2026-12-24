-- 0022_remove_legacy_report_reupload
--
-- The legacy report re-upload is removed: its endpoint (students-legacy-import) read the dropped
-- Students table and wrote to a SessionRecords table that never existed, and no screen opened it.
-- Its permission can_reupload_legacy_reports is removed from permission_registry and from every
-- org's permissions. Past reports enter through Import Workspaces (session reports plan, step 6.4).
--
-- Safe to run more than once. A new database needs only setup-sql.js.

BEGIN;

CREATE TABLE IF NOT EXISTS public.schema_migrations (
  version text PRIMARY KEY,
  applied_at timestamptz NOT NULL DEFAULT now()
);
ALTER TABLE public.schema_migrations ENABLE ROW LEVEL SECURITY;

SELECT set_config('reinex.actor', 'system:migration_0022', true);

UPDATE public.organizations
SET permissions = permissions - 'can_reupload_legacy_reports'
WHERE jsonb_typeof(permissions) = 'object' AND permissions ? 'can_reupload_legacy_reports';

DELETE FROM public.permission_registry WHERE permission_key = 'can_reupload_legacy_reports';

INSERT INTO public.schema_migrations (version)
VALUES ('0022_remove_legacy_report_reupload')
ON CONFLICT (version) DO NOTHING;

COMMIT;
