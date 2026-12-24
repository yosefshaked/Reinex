-- 0021_org_feature_registry
--
-- The org features the system admin console turns on and off (api/_shared/org-features.js):
--   1. invitation_expiry_seconds is removed from permission_registry and from every org's
--      permissions: no code read it (an invitation lasts DEFAULT_INVITATION_TTL_DAYS in
--      api/invitations/index.js).
--   2. The registry texts of can_use_custom_logo_on_exports no longer name the old product.
--      The seed in database/setup-sql.js keeps an existing description, so the new text is set here.
--
-- Safe to run more than once. A new database needs only setup-sql.js.

BEGIN;

CREATE TABLE IF NOT EXISTS public.schema_migrations (
  version text PRIMARY KEY,
  applied_at timestamptz NOT NULL DEFAULT now()
);
ALTER TABLE public.schema_migrations ENABLE ROW LEVEL SECURITY;

SELECT set_config('reinex.actor', 'system:migration_0021', true);

UPDATE public.organizations
SET permissions = permissions - 'invitation_expiry_seconds'
WHERE jsonb_typeof(permissions) = 'object' AND permissions ? 'invitation_expiry_seconds';

DELETE FROM public.permission_registry WHERE permission_key = 'invitation_expiry_seconds';

UPDATE public.permission_registry
SET description_en = 'Allow organization to print its custom logo on PDF exports',
    description_he = 'אפשר לארגון להדפיס את הלוגו המותאם שלו בייצוא PDF',
    updated_at = now()
WHERE permission_key = 'can_use_custom_logo_on_exports';

INSERT INTO public.schema_migrations (version)
VALUES ('0021_org_feature_registry')
ON CONFLICT (version) DO NOTHING;

COMMIT;
