-- 0006_function_execute_privileges
--
-- Closes direct execution of the SECURITY DEFINER functions in schema public.
--
-- The default privileges of schema public grant EXECUTE on every new function directly to anon,
-- authenticated and service_role. The snapshot only revoked from PUBLIC, which does not remove those
-- grants, granted the finance RPCs to authenticated as well, and makes anon and authenticated members
-- of app_user. So all 15 SECURITY DEFINER functions (they run as their owner and bypass RLS) could be
-- executed with the public anon key through /rest/v1/rpc.
--
--   1. Drops the three functions nothing uses any more (no caller, policy, view, trigger or dependent
--      function): the patch engine of the old per-customer databases, schema_run_selects_v1 and
--      schema_execute_statements_v1, and get_my_org_ids. RESTRICT: if anything still depends on one,
--      the migration stops instead of dropping the dependent object.
--   2. For each remaining function: revokes it from PUBLIC, anon, authenticated, service_role and
--      app_user, then grants only the roles that call it.
--   3. Checks the result before recording itself, and raises (rolling everything back) when an
--      expected function is missing, a removed one still exists, another SECURITY DEFINER function
--      exists in public, or the effective EXECUTE of anon, authenticated, service_role or app_user, or
--      a PUBLIC grant, differs from the list.
--
-- The list and the reason for each role are in database/function-privileges.js; database/setup-sql.js
-- ends with the same statements ("Function execute privileges"), so running the snapshot afterwards
-- keeps them.
--
-- Safe to run more than once. On an existing database run this file first and
-- database/setup-sql.js after it. A new database needs only setup-sql.js.

BEGIN;

CREATE TABLE IF NOT EXISTS public.schema_migrations (
  version text PRIMARY KEY,
  applied_at timestamptz NOT NULL DEFAULT now()
);
ALTER TABLE public.schema_migrations ENABLE ROW LEVEL SECURITY;

-- 1. Functions that are no longer used ---------------------------------------------------------

DROP FUNCTION IF EXISTS public.schema_run_selects_v1(text[]) RESTRICT;
DROP FUNCTION IF EXISTS public.schema_execute_statements_v1(text[], boolean, text) RESTRICT;
DROP FUNCTION IF EXISTS public.get_my_org_ids() RESTRICT;

-- 2 + 3. Privileges, then the check of the result ----------------------------------------------

DO $$
DECLARE
  r record;
  v_oid oid;
  v_role text;
  v_expected boolean;
  v_actual boolean;
  v_problems text[] := ARRAY[]::text[];
  v_signature text;
  v_extra text;
BEGIN
  CREATE TEMP TABLE pg_temp.function_execute_grants (signature text PRIMARY KEY, grants text[]) ON COMMIT DROP;
  INSERT INTO pg_temp.function_execute_grants (signature, grants)
  SELECT v.signature, string_to_array(replace(v.grants, ' ', ''), ',')
  FROM (VALUES
      ('public.ensure_my_profile_exists(text, text, text, text)', 'authenticated'),
      ('public.create_organization(text)', 'authenticated'),
      ('public.get_active_org_id()', 'authenticated'),
      ('public.get_public_base_tables()', 'service_role'),
      ('public.list_pending_session_reports(uuid, uuid, integer, integer)', 'service_role'),
      ('public.setup_assistant_diagnostics()', 'authenticated, service_role'),
      ('public.schema_introspection_v1()', 'service_role'),
      ('public.create_commitment_transfer_atomic(uuid, uuid, integer, uuid, uuid, uuid, text, integer, timestamptz, text, uuid)', 'service_role'),
      ('public.ensure_hmo_authorization_and_link_commitment(uuid, jsonb, uuid)', 'service_role'),
      ('public.create_commitment_and_ledger_entry(uuid, uuid, uuid, text, integer, integer, uuid, text, boolean, timestamptz, jsonb, uuid, uuid, uuid)', 'service_role'),
      ('public.update_commitment_and_record_delta(uuid, uuid, uuid, uuid, text, integer, integer, uuid, text, boolean, timestamptz, jsonb)', 'service_role'),
      ('public.batch_sync_lesson_ledger_entries(uuid, uuid, uuid, jsonb)', 'service_role')
    ) AS v(signature, grants);

  FOR r IN SELECT * FROM pg_temp.function_execute_grants LOOP
    IF to_regprocedure(r.signature) IS NULL THEN
      v_problems := v_problems || format('%s does not exist', r.signature);
      CONTINUE;
    END IF;
    EXECUTE format('REVOKE ALL ON FUNCTION %s FROM PUBLIC, anon, authenticated, service_role, app_user', r.signature);
    IF cardinality(r.grants) > 0 THEN
      EXECUTE format('GRANT EXECUTE ON FUNCTION %s TO %s', r.signature, array_to_string(r.grants, ', '));
    END IF;
  END LOOP;

  -- The check.
  FOREACH v_signature IN ARRAY ARRAY[
      'public.schema_run_selects_v1(text[])',
      'public.schema_execute_statements_v1(text[], boolean, text)',
      'public.get_my_org_ids()'
  ] LOOP
    IF to_regprocedure(v_signature) IS NOT NULL THEN
      v_problems := v_problems || format('%s was to be removed but still exists', v_signature);
    END IF;
  END LOOP;

  FOR v_extra IN
    SELECT p.oid::regprocedure::text
    FROM pg_proc p
    WHERE p.pronamespace = 'public'::regnamespace
      AND p.prosecdef
      AND p.oid NOT IN (
        SELECT to_regprocedure(g.signature) FROM pg_temp.function_execute_grants g
        WHERE to_regprocedure(g.signature) IS NOT NULL
      )
  LOOP
    v_problems := v_problems || format('SECURITY DEFINER function %s is not in the list', v_extra);
  END LOOP;

  FOR r IN SELECT * FROM pg_temp.function_execute_grants LOOP
    v_oid := to_regprocedure(r.signature);
    CONTINUE WHEN v_oid IS NULL;
    FOREACH v_role IN ARRAY ARRAY['anon', 'authenticated', 'service_role', 'app_user'] LOOP
      v_expected := v_role = ANY (r.grants);
      v_actual := has_function_privilege(v_role, v_oid, 'EXECUTE');
      IF v_actual IS DISTINCT FROM v_expected THEN
        v_problems := v_problems || format('%s: EXECUTE for %s is %s, expected %s', r.signature, v_role, v_actual, v_expected);
      END IF;
    END LOOP;
    IF EXISTS (
      SELECT 1 FROM pg_proc p, aclexplode(COALESCE(p.proacl, acldefault('f', p.proowner))) a
      WHERE p.oid = v_oid AND a.grantee = 0
    ) THEN
      v_problems := v_problems || format('%s is still granted to PUBLIC', r.signature);
    END IF;
  END LOOP;

  IF cardinality(v_problems) > 0 THEN
    RAISE EXCEPTION '0006_function_execute_privileges failed its check; nothing was applied:%',
      E'\n  - ' || array_to_string(v_problems, E'\n  - ');
  END IF;
END $$;

INSERT INTO public.schema_migrations (version)
VALUES ('0006_function_execute_privileges')
ON CONFLICT (version) DO NOTHING;

COMMIT;
