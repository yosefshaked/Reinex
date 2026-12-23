// Who may execute each SECURITY DEFINER function in the public schema.
//
// Why this exists: on Supabase, the default privileges of schema public grant EXECUTE on every new
// function directly to anon, authenticated and service_role. `REVOKE ... FROM PUBLIC` does not remove
// those direct grants, and the anon key is public (it ships in the browser bundle), so a SECURITY
// DEFINER function (it runs as its owner and bypasses RLS) is callable by anyone through
// /rest/v1/rpc/<name> unless it is revoked from each role by name.
//
// The rule (docs/project-rules/00-core-rules.md, "Function privileges"): every SECURITY DEFINER
// function in database/setup-sql.js has an entry here, by full signature (a SECURITY INVOKER
// function that only the API may call has one too), and the snapshot's last
// section, "Function execute privileges", revokes it from PUBLIC, anon, authenticated, service_role
// and app_user and grants exactly the roles listed here. No GRANT on these functions appears anywhere
// else. `npm run lint:sql` (SQL019) and tests/function-privileges.test.js enforce it, and migration
// 0006_function_execute_privileges checks the live result before it records itself.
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
  {
    signature: 'public.purge_expired_audit_log()',
    grants: ['service_role'],
    reason: 'api/backup-run (the nightly job) deletes the audit_log rows past their expiry.',
  },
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
  // RLS helper.
  {
    signature: 'public.get_active_org_id()',
    grants: ['authenticated'],
    reason: 'Every tenant RLS policy (TO authenticated, app_user) calls it; it checks the caller\'s membership in x-org-id. Without EXECUTE, an anon request that reaches a policy through app_user fails with "permission denied" instead of "forbidden".',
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
  // SECURITY INVOKER, managed here so only the API can call it.
  {
    signature: 'public.list_students_roster(uuid, text, uuid, text, text[], uuid, text, text, integer, integer)',
    grants: ['service_role'],
    reason: 'api/students-list (the list GET) after ensureMembership and the instructor scope; it takes p_org_id. SECURITY INVOKER, so RLS applies to any other role.',
  },
  {
    signature: 'public.set_client_profile_status(uuid, uuid, text, date, date, text, uuid)',
    grants: ['service_role'],
    reason: 'api/students-list (PATCH) after ensureMembership and the admin/office check; it takes p_org_id and p_actor_user_id. SECURITY INVOKER, so RLS applies to any other role.',
  },
  {
    signature: 'public.billing_charge_facts(uuid, uuid, date, date, text)',
    grants: ['service_role'],
    reason: 'api/_shared/billing-facts.js (the live charges, stage 7) after ensureMembership and the role check of its caller; it takes p_org_id. Read only. SECURITY INVOKER, so RLS applies to any other role.',
  },
  {
    signature: 'public.mark_insurance_submissions(uuid, jsonb, uuid)',
    grants: ['service_role'],
    reason: 'api/_shared/hmo-pipeline.js (marking HMO lines submitted, stage 7 S7) after ensureMembership, the admin/office check and the readiness check; it takes p_org_id and p_actor_user_id. SECURITY INVOKER, so RLS applies to any other role.',
  },
  {
    signature: 'public.hmo_moved_submissions(uuid, date, date, text)',
    grants: ['service_role'],
    reason: 'api/_shared/hmo-pipeline.js (the lesson date of a submitted HMO line at its submission, stage 7 S7f) after ensureMembership and the role check of its caller; it takes p_org_id. Read only. SECURITY INVOKER, so RLS applies to any other role.',
  },
  {
    signature: 'public.resubmit_insurance_submission(uuid, uuid, uuid, uuid)',
    grants: ['service_role'],
    reason: 'api/_shared/hmo-pipeline.js (submitting a rejected HMO line again, stage 7 S7) after ensureMembership, the admin/office check and the month check; it takes p_org_id and p_actor_user_id. SECURITY INVOKER, so RLS applies to any other role.',
  },
  {
    signature: 'public.save_employee_leave_entry(uuid, uuid, jsonb, jsonb, uuid)',
    grants: ['service_role'],
    reason: 'api/employee-leave (saving a leave entry with its days and balance usage in one transaction) after ensureMembership, the manager check and the conflict checks; it takes p_org_id and p_actor_user_id. SECURITY INVOKER, so RLS applies to any other role.',
  },
  {
    signature: 'public.cancel_employee_leave_entry(uuid, uuid, uuid)',
    grants: ['service_role'],
    reason: 'api/employee-leave (cancelling a leave entry and removing its days and balance usage in one transaction) after ensureMembership and the manager check; it takes p_org_id and p_actor_user_id. SECURITY INVOKER, so RLS applies to any other role.',
  },
]);

/**
 * SECURITY DEFINER functions that were removed. The snapshot must not define them again; `migration`
 * names the file that drops them (without CASCADE) and checks that they are gone.
 */
export const REMOVED_FUNCTIONS = Object.freeze([
  {
    signature: 'public.schema_run_selects_v1(text[])',
    migration: '0006',
    reason: 'Patch engine for the old per-customer databases (commit f6f1f354). No caller, policy, view, trigger or dependent function.',
  },
  {
    signature: 'public.schema_execute_statements_v1(text[], boolean, text)',
    migration: '0006',
    reason: 'Same patch engine; ran arbitrary SQL as the owner. No caller or catalog dependency.',
  },
  {
    signature: 'public.get_my_org_ids()',
    migration: '0006',
    reason: 'No caller, and no RLS policy or function uses it.',
  },
  {
    signature: 'public.create_commitment_transfer_atomic(uuid, uuid, integer, uuid, uuid, uuid, text, integer, timestamptz, text, uuid)',
    migration: '0020',
    reason: 'The commitments and lesson-charge rows they wrote were removed in stage 7 (S8); no caller.',
  },
  {
    signature: 'public.ensure_hmo_authorization_and_link_commitment(uuid, jsonb, uuid)',
    migration: '0020',
    reason: 'The commitments and lesson-charge rows they wrote were removed in stage 7 (S8); no caller.',
  },
  {
    signature: 'public.create_commitment_and_ledger_entry(uuid, uuid, uuid, text, integer, integer, uuid, text, boolean, timestamptz, jsonb, uuid, uuid, uuid)',
    migration: '0020',
    reason: 'The commitments and lesson-charge rows they wrote were removed in stage 7 (S8); no caller.',
  },
  {
    signature: 'public.update_commitment_and_record_delta(uuid, uuid, uuid, uuid, text, integer, integer, uuid, text, boolean, timestamptz, jsonb)',
    migration: '0020',
    reason: 'The commitments and lesson-charge rows they wrote were removed in stage 7 (S8); no caller.',
  },
  {
    signature: 'public.batch_sync_lesson_ledger_entries(uuid, uuid, uuid, jsonb)',
    migration: '0020',
    reason: 'The commitments and lesson-charge rows they wrote were removed in stage 7 (S8); no caller.',
  },
]);

// ---------------------------------------------------------------------------------------------
// Signatures

const TYPE_ALIASES = new Map([
  ['timestamptz', 'timestamp with time zone'],
  ['timestamp', 'timestamp without time zone'],
  ['timetz', 'time with time zone'],
  ['time', 'time without time zone'],
  ['int', 'integer'],
  ['int4', 'integer'],
  ['int8', 'bigint'],
  ['int2', 'smallint'],
  ['bool', 'boolean'],
  ['varchar', 'character varying'],
  ['char', 'character'],
  ['float8', 'double precision'],
  ['float4', 'real'],
  ['decimal', 'numeric'],
]);

// Words that start a multi-word type, so a parameter beginning with one has no name.
const MULTIWORD_TYPE_STARTS = new Set(['timestamp', 'time', 'double', 'character', 'bit', 'interval']);
const ARG_MODES = new Set(['in', 'out', 'inout', 'variadic']);

/** Canonical form of one argument type: lower case, no quotes or typmods, aliases resolved. */
export function normalizeType(raw) {
  let type = String(raw).replace(/"/g, '').replace(/\s+/g, ' ').trim().toLowerCase();
  let arraySuffix = '';
  const arrayMatch = type.match(/((?:\s*\[\s*\d*\s*\])+)$/);
  if (arrayMatch) {
    arraySuffix = '[]'.repeat((arrayMatch[1].match(/\[/g) || []).length);
    type = type.slice(0, -arrayMatch[1].length).trim();
  }
  type = type.replace(/\s*\([^)]*\)/g, '').replace(/^(pg_catalog|public)\./, '').trim();
  if (TYPE_ALIASES.has(type)) {
    type = TYPE_ALIASES.get(type);
  }
  return `${type}${arraySuffix}`;
}

/** Split a parameter list on the commas that are not inside parentheses or quotes. */
function splitTopLevel(text) {
  const parts = [];
  let depth = 0;
  let quote = null;
  let current = '';
  for (const char of text) {
    if (quote) {
      current += char;
      if (char === quote) quote = null;
      continue;
    }
    if (char === '\'' || char === '"') {
      quote = char;
    } else if (char === '(' || char === '[') {
      depth += 1;
    } else if (char === ')' || char === ']') {
      depth -= 1;
    } else if (char === ',' && depth === 0) {
      parts.push(current);
      current = '';
      continue;
    }
    current += char;
  }
  if (current.trim()) parts.push(current);
  return parts.map((part) => part.trim()).filter(Boolean);
}

/**
 * The identity argument types of a parameter list, as written in CREATE FUNCTION (names, defaults
 * and OUT parameters allowed) or in GRANT/REVOKE (types only).
 */
export function identityArgTypes(paramList) {
  const types = [];
  for (const param of splitTopLevel(paramList)) {
    let text = param.replace(/\s+(DEFAULT\s+[\s\S]*|=\s*[\s\S]*)$/i, '').trim();
    let words = text.split(/\s+/);
    let mode = 'in';
    if (words.length > 1 && ARG_MODES.has(words[0].toLowerCase())) {
      mode = words[0].toLowerCase();
      words = words.slice(1);
    }
    if (mode === 'out') continue;
    if (words.length > 1 && !MULTIWORD_TYPE_STARTS.has(words[0].toLowerCase().replace(/"/g, ''))) {
      words = words.slice(1); // drop the parameter name
    }
    text = words.join(' ');
    types.push(normalizeType(text));
  }
  return types;
}

/** "name(type,type)" for a function name and its parameter list. */
export function signatureKey(name, paramList) {
  const bareName = String(name).replace(/"/g, '').replace(/^public\./i, '').trim().toLowerCase();
  return `${bareName}(${identityArgTypes(paramList).join(',')})`;
}

/** Parse "public.f(uuid, text[])" into its key. */
export function keyOfSignature(signature) {
  const text = String(signature).trim();
  const open = text.indexOf('(');
  const close = findMatchingParen(text, open);
  if (open === -1 || close === -1) throw new Error(`Not a function signature: ${signature}`);
  return signatureKey(text.slice(0, open), text.slice(open + 1, close));
}

/** Index of the ")" that closes the "(" at `open`, or -1. */
function findMatchingParen(text, open) {
  if (open < 0 || text[open] !== '(') return -1;
  let depth = 0;
  let quote = null;
  for (let index = open; index < text.length; index += 1) {
    const char = text[index];
    if (quote) {
      if (char === quote) quote = null;
      continue;
    }
    if (char === '\'') quote = char;
    else if (char === '(') depth += 1;
    else if (char === ')') {
      depth -= 1;
      if (depth === 0) return index;
    }
  }
  return -1;
}

function stripLineComments(sqlText) {
  return String(sqlText).replace(/--[^\n]*/g, '');
}

/** Every function the SQL text creates in schema public: { key, definer, index }. */
export function findCreatedFunctions(sqlText) {
  const text = stripLineComments(sqlText);
  const found = [];
  const pattern = /CREATE\s+(?:OR\s+REPLACE\s+)?FUNCTION\s+((?:public\.)?"?\w+"?)\s*\(/gi;
  let match;
  while ((match = pattern.exec(text)) !== null) {
    const open = match.index + match[0].length - 1;
    const close = findMatchingParen(text, open);
    if (close === -1) continue;
    const name = match[1];
    // The header runs to the body: a dollar quote or a single-quoted AS.
    const rest = text.slice(close + 1);
    const bodyStart = rest.search(/\$\w*\$|\bAS\s+'/i);
    const header = bodyStart === -1 ? rest : rest.slice(0, bodyStart);
    found.push({
      key: signatureKey(name, text.slice(open + 1, close)),
      definer: /\bSECURITY\s+DEFINER\b/i.test(header),
      index: match.index,
    });
    pattern.lastIndex = close + 1;
  }
  return found;
}

/** Keys of the SECURITY DEFINER functions the SQL text creates. */
export function findSecurityDefinerFunctions(sqlText) {
  return new Set(findCreatedFunctions(sqlText).filter((fn) => fn.definer).map((fn) => fn.key));
}

/** Every GRANT/REVOKE ... ON FUNCTION statement: { verb, key, roles, index }. */
export function findFunctionPrivilegeStatements(sqlText) {
  const text = stripLineComments(sqlText);
  const statements = [];
  const pattern = /\b(GRANT|REVOKE)\b[^;]*?\bON\s+FUNCTION\s+((?:public\.)?"?\w+"?)\s*\(/gi;
  let match;
  while ((match = pattern.exec(text)) !== null) {
    const open = match.index + match[0].length - 1;
    const close = findMatchingParen(text, open);
    if (close === -1) continue;
    const end = text.indexOf(';', close);
    const tail = text.slice(close + 1, end === -1 ? text.length : end);
    const rolesMatch = tail.match(/\b(?:TO|FROM)\s+([\s\S]*)$/i);
    const roles = rolesMatch
      ? rolesMatch[1].split(',').map((role) => role.trim().replace(/"/g, '')).filter(Boolean)
      : [];
    statements.push({
      verb: match[1].toUpperCase(),
      key: signatureKey(match[2], text.slice(open + 1, close)),
      roles,
      index: match.index,
    });
    pattern.lastIndex = close + 1;
  }
  return statements;
}

/** The exact statements the privileges section holds for one entry. */
export function expectedStatements(entry) {
  const statements = [`REVOKE ALL ON FUNCTION ${entry.signature} FROM ${MANAGED_ROLES.join(', ')};`];
  if (entry.grants.length > 0) {
    statements.push(`GRANT EXECUTE ON FUNCTION ${entry.signature} TO ${entry.grants.join(', ')};`);
  }
  return statements;
}

function sameRoles(left, right) {
  const normalize = (roles) => [...new Set(roles.map((role) => role.toLowerCase()))].sort().join(',');
  return normalize(left) === normalize(right);
}

/**
 * Problems with the function privileges of a snapshot, by full signature. An empty list means:
 * every SECURITY DEFINER function has an entry and every entry has a function; no removed function
 * is defined; the privileges section comes after every CREATE FUNCTION; it revokes each entry from
 * all managed roles and grants exactly the listed roles; and no other statement grants them.
 */
export function checkFunctionPrivileges(sqlText, entries = FUNCTION_EXECUTE_GRANTS, removed = REMOVED_FUNCTIONS) {
  const problems = [];
  const text = String(sqlText || '');
  const byKey = new Map(entries.map((entry) => [keyOfSignature(entry.signature), entry]));
  const removedKeys = new Set(removed.map((entry) => keyOfSignature(entry.signature)));
  const created = findCreatedFunctions(text);
  const definers = new Set(created.filter((fn) => fn.definer).map((fn) => fn.key));

  for (const key of definers) {
    if (!byKey.has(key)) {
      problems.push(`SECURITY DEFINER function public.${key} has no entry in database/function-privileges.js.`);
    }
  }
  const createdKeys = new Set(created.map((fn) => fn.key));
  for (const [key, entry] of byKey) {
    if (!createdKeys.has(key)) {
      problems.push(`${entry.signature} has an entry but the snapshot does not create it.`);
    }
    for (const role of entry.grants) {
      if (FORBIDDEN_GRANTEES.some((forbidden) => forbidden.toLowerCase() === role.toLowerCase())) {
        problems.push(`${entry.signature} must not be granted to ${role}.`);
      }
    }
  }
  for (const fn of created) {
    if (removedKeys.has(fn.key)) {
      problems.push(`public.${fn.key} was removed (REMOVED_FUNCTIONS) and must not be created again.`);
    }
  }

  const markerPosition = text.indexOf(PRIVILEGES_SECTION_MARKER);
  if (markerPosition === -1) {
    problems.push(`The section "${PRIVILEGES_SECTION_MARKER}" is missing.`);
    return problems;
  }
  // Positions below are in the comment-stripped text; the marker starts a line, so stripping the
  // prefix gives the marker's position there.
  const markerIndex = stripLineComments(text.slice(0, markerPosition)).length;
  if (created.some((fn) => fn.index >= markerIndex)) {
    problems.push('The privileges section must come after every CREATE FUNCTION in the snapshot.');
  }

  const statements = findFunctionPrivilegeStatements(text);
  for (const statement of statements) {
    const inSection = statement.index >= markerIndex;
    if (!inSection && statement.verb === 'GRANT' && (byKey.has(statement.key) || removedKeys.has(statement.key))) {
      problems.push(`public.${statement.key} is granted before the privileges section; grant it only there.`);
    }
    if (inSection && !byKey.has(statement.key)) {
      problems.push(`The privileges section names public.${statement.key}, which has no entry.`);
    }
  }

  for (const [key, entry] of byKey) {
    const inSection = statements.filter((statement) => statement.index >= markerIndex && statement.key === key);
    const revokes = inSection.filter((statement) => statement.verb === 'REVOKE');
    const grants = inSection.filter((statement) => statement.verb === 'GRANT');
    const fullRevoke = revokes.some((statement) => MANAGED_ROLES.every(
      (role) => statement.roles.some((candidate) => candidate.toLowerCase() === role.toLowerCase()),
    ));
    if (!fullRevoke) {
      problems.push(`The privileges section must revoke ${entry.signature} from ${MANAGED_ROLES.join(', ')}.`);
    }
    if (revokes.length > 0 && grants.some((grant) => grant.index < revokes[0].index)) {
      problems.push(`${entry.signature} is granted before it is revoked in the privileges section.`);
    }
    const expectedGrantCount = entry.grants.length > 0 ? 1 : 0;
    if (grants.length !== expectedGrantCount) {
      problems.push(`${entry.signature} has ${grants.length} GRANT statements in the privileges section; expected ${expectedGrantCount}.`);
    } else if (grants.length === 1 && !sameRoles(grants[0].roles, entry.grants)) {
      problems.push(`${entry.signature} is granted to ${grants[0].roles.join(', ')}; expected ${entry.grants.join(', ')}.`);
    }
  }

  return problems;
}
