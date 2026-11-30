// Who may execute each SECURITY DEFINER function in the public schema.
//
// Why this exists: on Supabase, the default privileges of schema public grant EXECUTE on every new
// function directly to anon, authenticated and service_role. `REVOKE ... FROM PUBLIC` does not remove
// those direct grants, and the anon key is public (it ships in the browser bundle), so a SECURITY
// DEFINER function (it runs as its owner and bypasses RLS) is callable by anyone through
// /rest/v1/rpc/<name> unless it is revoked from each role by name.
//
// The rule (docs/project-rules/00-core-rules.md, "Function privileges"): every SECURITY DEFINER
// function in database/setup-sql.js has an entry here, and the snapshot's last section,
// "Function execute privileges", revokes it from PUBLIC, anon, authenticated, service_role and app_user and
// grants exactly the roles listed here. No GRANT EXECUTE on these functions appears anywhere else.
// `npm run lint:sql` (SQL019) and tests/function-privileges.test.js enforce it.
//
// Roles: only the ones listed in `grants` may execute. Never grant one of these functions to anon,
// PUBLIC or app_user: the snapshot runs `GRANT app_user TO postgres, authenticated, anon`, so a grant
// to app_user is a grant to anon. (The app_user key the snapshot prints is not used by the app today;
// the Setup Assistant checks with the signed-in user's session.)

export const PRIVILEGES_SECTION_MARKER = '-- Function execute privileges (SECURITY DEFINER)';

export const MANAGED_ROLES = Object.freeze(['PUBLIC', 'anon', 'authenticated', 'service_role', 'app_user']);

/** Roles a SECURITY DEFINER function is never granted to. */
export const FORBIDDEN_GRANTEES = Object.freeze(['PUBLIC', 'anon', 'app_user']);

export const FUNCTION_EXECUTE_GRANTS = Object.freeze([
  // Called from the browser with the user's session; each raises 'unauthenticated' without a user.
  {
    signature: 'public.ensure_my_profile_exists(text, text, text, text)',
    grants: ['authenticated'],
    reason: 'src/org/OrgContext.jsx creates the signed-in user\'s own profile (auth.uid()).',
  },
  {
    signature: 'public.create_organization(text)',
    grants: ['authenticated'],
    reason: 'src/api/organizations.js; requires auth.uid() and the can_create_organizations or system-admin flag.',
  },
  // RLS helpers.
  {
    signature: 'public.get_active_org_id()',
    grants: ['authenticated'],
    reason: 'Every tenant RLS policy (TO authenticated, app_user) calls it; it checks the caller\'s membership in x-org-id. Without EXECUTE, an anon request that reaches a policy through app_user fails with "permission denied" instead of "forbidden".',
  },
  {
    signature: 'public.get_my_org_ids()',
    grants: [],
    reason: 'No caller and no policy uses it (it returns only the caller\'s own orgs). Not granted until something needs it.',
  },
  // Server only (the API's service-role client).
  {
    signature: 'public.get_public_base_tables()',
    grants: ['service_role'],
    reason: 'api/_shared/backup-utils.js (backup coverage check).',
  },
  {
    signature: 'public.list_pending_session_reports(uuid, uuid, integer, integer)',
    grants: ['service_role'],
    reason: 'api/session-reports after ensureMembership; it takes p_org_id and has no access check of its own.',
  },
  {
    signature: 'public.setup_assistant_diagnostics()',
    grants: ['authenticated', 'service_role'],
    reason: 'src/components/settings/SetupAssistant.jsx (signed-in admin console) and api/settings; it reports only which schema objects exist.',
  },
  {
    signature: 'public.schema_introspection_v1()',
    grants: ['service_role'],
    reason: 'api/org-purge/drift-check.js.',
  },
  {
    signature: 'public.schema_run_selects_v1(text[])',
    grants: [],
    reason: 'No caller. Runs arbitrary SELECTs as the owner; only the owner (postgres) may run it.',
  },
  {
    signature: 'public.schema_execute_statements_v1(text[], boolean, text)',
    grants: [],
    reason: 'No caller. Runs arbitrary SQL as the owner; only the owner (postgres) may run it.',
  },
  // Finance RPCs: no caller today. They trust p_org_id and p_actor_user_id, so never the browser.
  {
    signature: 'public.create_commitment_transfer_atomic(uuid, uuid, integer, uuid, uuid, uuid, text, integer, timestamptz, text, uuid)',
    grants: ['service_role'],
    reason: 'Server-side finance RPC; no internal access check.',
  },
  {
    signature: 'public.ensure_hmo_authorization_and_link_commitment(uuid, jsonb, uuid)',
    grants: ['service_role'],
    reason: 'Server-side finance RPC; no internal access check.',
  },
  {
    signature: 'public.create_commitment_and_ledger_entry(uuid, uuid, uuid, text, integer, integer, uuid, text, boolean, timestamptz, jsonb, uuid, uuid, uuid)',
    grants: ['service_role'],
    reason: 'Server-side finance RPC; no internal access check.',
  },
  {
    signature: 'public.update_commitment_and_record_delta(uuid, uuid, uuid, uuid, text, integer, integer, uuid, text, boolean, timestamptz, jsonb)',
    grants: ['service_role'],
    reason: 'Server-side finance RPC; no internal access check.',
  },
  {
    signature: 'public.batch_sync_lesson_ledger_entries(uuid, uuid, uuid, jsonb)',
    grants: ['service_role'],
    reason: 'Server-side finance RPC; no internal access check.',
  },
]);

function normalizeSpace(value) {
  return String(value).replace(/\s+/g, ' ').trim();
}

/** The function name without schema or arguments, lower case. */
export function functionName(signature) {
  return normalizeSpace(signature).replace(/^public\./i, '').replace(/\s*\(.*$/, '').replace(/"/g, '').toLowerCase();
}

/** The exact statements the privileges section must contain for one entry. */
export function expectedStatements(entry) {
  const statements = [`REVOKE ALL ON FUNCTION ${entry.signature} FROM ${MANAGED_ROLES.join(', ')};`];
  if (entry.grants.length > 0) {
    statements.push(`GRANT EXECUTE ON FUNCTION ${entry.signature} TO ${entry.grants.join(', ')};`);
  }
  return statements;
}

function stripLineComments(sqlText) {
  return sqlText.replace(/--[^\n]*/g, '');
}

/** Names of the functions the SQL text creates as SECURITY DEFINER. */
export function findSecurityDefinerFunctions(sqlText) {
  const names = new Set();
  const pattern = /CREATE\s+(?:OR\s+REPLACE\s+)?FUNCTION\s+(?:public\.)?"?(\w+)"?\s*\(([\s\S]*?)\$(\w*)\$/gi;
  const text = stripLineComments(sqlText);
  let match;
  while ((match = pattern.exec(text)) !== null) {
    // The header runs from the name to the opening dollar quote; SECURITY DEFINER is declared there.
    if (/\bSECURITY\s+DEFINER\b/i.test(match[2])) {
      names.add(match[1].toLowerCase());
    }
  }
  return names;
}

/**
 * Problems with the function privileges of a snapshot. An empty list means: every SECURITY DEFINER
 * function has an entry, the privileges section is the last thing in the file that creates or grants
 * these functions, and it holds exactly the expected statements.
 */
export function checkFunctionPrivileges(sqlText, entries = FUNCTION_EXECUTE_GRANTS) {
  const problems = [];
  const text = String(sqlText || '');
  const byName = new Map(entries.map((entry) => [functionName(entry.signature), entry]));

  for (const name of findSecurityDefinerFunctions(text)) {
    if (!byName.has(name)) {
      problems.push(`SECURITY DEFINER function public.${name} has no entry in database/function-privileges.js.`);
    }
  }

  const markerIndex = text.indexOf(PRIVILEGES_SECTION_MARKER);
  if (markerIndex === -1) {
    problems.push(`The section "${PRIVILEGES_SECTION_MARKER}" is missing.`);
    return problems;
  }

  const before = stripLineComments(text.slice(0, markerIndex));
  const section = stripLineComments(text.slice(markerIndex));
  const sectionStatements = new Set(
    section.split(';').map((part) => normalizeSpace(part)).filter(Boolean).map((part) => `${part};`),
  );

  if (/CREATE\s+(?:OR\s+REPLACE\s+)?FUNCTION/i.test(section)) {
    problems.push('The privileges section must come after every CREATE FUNCTION in the snapshot.');
  }

  for (const [name, entry] of byName) {
    const grantBefore = new RegExp(`GRANT\\s+(?:EXECUTE|ALL)[^;]*ON\\s+FUNCTION\\s+(?:public\\.)?"?${name}"?\\s*\\(`, 'i');
    if (grantBefore.test(before)) {
      problems.push(`public.${name} is granted before the privileges section; grant it only there.`);
    }
    for (const statement of expectedStatements(entry)) {
      if (!sectionStatements.has(normalizeSpace(statement))) {
        problems.push(`The privileges section is missing: ${statement}`);
      }
    }
    for (const role of entry.grants) {
      if (FORBIDDEN_GRANTEES.some((forbidden) => forbidden.toLowerCase() === role.toLowerCase())) {
        problems.push(`public.${name} must not be granted to ${role}.`);
      }
    }
    const anyGrant = new RegExp(`GRANT\\s+[^;]*ON\\s+FUNCTION\\s+(?:public\\.)?"?${name}"?\\s*\\(`, 'gi');
    const grantCount = (section.match(anyGrant) || []).length;
    if (grantCount !== (entry.grants.length > 0 ? 1 : 0)) {
      problems.push(`public.${name} has ${grantCount} GRANT statements in the privileges section; expected ${entry.grants.length > 0 ? 1 : 0}.`);
    }
  }

  return problems;
}
