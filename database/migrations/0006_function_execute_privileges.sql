-- 0006_function_execute_privileges
--
-- Closes direct execution of the SECURITY DEFINER functions in schema public.
--
-- The default privileges of schema public grant EXECUTE on every new function directly to anon,
-- authenticated and service_role. The snapshot only revoked from PUBLIC, which does not remove those
-- grants, and granted the finance RPCs to authenticated as well. So all 15 SECURITY DEFINER functions
-- (they run as their owner and bypass RLS) could be executed with the public anon key through
-- /rest/v1/rpc, including the arbitrary-SQL tool schema_execute_statements_v1.
--
-- For each function: revoke from PUBLIC, anon, authenticated, service_role and app_user (the
-- snapshot makes anon and authenticated members of app_user, so a grant to app_user reaches anon),
-- then grant only the roles that call it. The list and the reason for each role are in database/function-privileges.js;
-- database/setup-sql.js ends with the same statements ("Function execute privileges"), so running
-- the snapshot afterwards keeps them. A function that does not exist is skipped with a notice.
--
-- Safe to run more than once. On an existing database run this file first and
-- database/setup-sql.js after it. A new database needs only setup-sql.js.

BEGIN;

CREATE TABLE IF NOT EXISTS public.schema_migrations (
  version text PRIMARY KEY,
  applied_at timestamptz NOT NULL DEFAULT now()
);
ALTER TABLE public.schema_migrations ENABLE ROW LEVEL SECURITY;

DO $$
DECLARE
  r record;
BEGIN
  FOR r IN
    SELECT * FROM (VALUES
    ('public.ensure_my_profile_exists(text, text, text, text)', 'authenticated'),
    ('public.create_organization(text)', 'authenticated'),
    ('public.get_active_org_id()', 'authenticated'),
    ('public.get_my_org_ids()', ''),
    ('public.get_public_base_tables()', 'service_role'),
    ('public.list_pending_session_reports(uuid, uuid, integer, integer)', 'service_role'),
    ('public.setup_assistant_diagnostics()', 'authenticated, service_role'),
    ('public.schema_introspection_v1()', 'service_role'),
    ('public.schema_run_selects_v1(text[])', ''),
    ('public.schema_execute_statements_v1(text[], boolean, text)', ''),
    ('public.create_commitment_transfer_atomic(uuid, uuid, integer, uuid, uuid, uuid, text, integer, timestamptz, text, uuid)', 'service_role'),
    ('public.ensure_hmo_authorization_and_link_commitment(uuid, jsonb, uuid)', 'service_role'),
    ('public.create_commitment_and_ledger_entry(uuid, uuid, uuid, text, integer, integer, uuid, text, boolean, timestamptz, jsonb, uuid, uuid, uuid)', 'service_role'),
    ('public.update_commitment_and_record_delta(uuid, uuid, uuid, uuid, text, integer, integer, uuid, text, boolean, timestamptz, jsonb)', 'service_role'),
    ('public.batch_sync_lesson_ledger_entries(uuid, uuid, uuid, jsonb)', 'service_role')
    ) AS v(signature, grants)
  LOOP
    IF to_regprocedure(r.signature) IS NULL THEN
      RAISE NOTICE '0006: % does not exist; skipped.', r.signature;
      CONTINUE;
    END IF;
    EXECUTE format('REVOKE ALL ON FUNCTION %s FROM PUBLIC, anon, authenticated, service_role, app_user', r.signature);
    IF r.grants <> '' THEN
      EXECUTE format('GRANT EXECUTE ON FUNCTION %s TO %s', r.signature, r.grants);
    END IF;
  END LOOP;
END $$;

INSERT INTO public.schema_migrations (version)
VALUES ('0006_function_execute_privileges')
ON CONFLICT (version) DO NOTHING;

COMMIT;
