import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

import { SETUP_SQL_SCRIPT } from '../database/setup-sql.js';
import {
  FUNCTION_EXECUTE_GRANTS,
  PRIVILEGES_SECTION_MARKER,
  REMOVED_FUNCTIONS,
  checkFunctionPrivileges,
  expectedStatements,
  findSecurityDefinerFunctions,
  identityArgTypes,
  keyOfSignature,
} from '../database/function-privileges.js';

const repoRoot = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const migration = fs.readFileSync(
  path.join(repoRoot, 'database/migrations/0006_function_execute_privileges.sql'),
  'utf8',
);

const byKey = new Map(FUNCTION_EXECUTE_GRANTS.map((entry) => [keyOfSignature(entry.signature), entry]));
const grantsOf = (name) => FUNCTION_EXECUTE_GRANTS.find((entry) => entry.signature.startsWith(`public.${name}(`)).grants;

// ------------------------------------------------------------------ the real snapshot and matrix

test('the snapshot passes the function privileges check', () => {
  assert.deepEqual(checkFunctionPrivileges(SETUP_SQL_SCRIPT), []);
});

test('every SECURITY DEFINER signature in the snapshot has exactly one entry', () => {
  const definers = [...findSecurityDefinerFunctions(SETUP_SQL_SCRIPT)].sort();
  assert.equal(definers.length, 8);
  for (const key of definers) {
    assert.ok(byKey.has(key), key);
  }
  assert.equal(byKey.size, FUNCTION_EXECUTE_GRANTS.length);
});

test('the managed SECURITY INVOKER functions are the students roster, the client status change, the live charge facts, the HMO submission mark, resubmission and moved lines, and the leave save and cancel, server only', () => {
  const definers = findSecurityDefinerFunctions(SETUP_SQL_SCRIPT);
  const invokers = [...byKey.keys()].filter((key) => !definers.has(key)).sort();
  assert.deepEqual(invokers, [
    'billing_charge_facts(uuid,uuid,date,date,text)',
    'cancel_employee_leave_entry(uuid,uuid,uuid)',
    'hmo_moved_submissions(uuid,date,date,text)',
    'list_students_roster(uuid,text,uuid,text,text[],uuid,text,text,integer,integer)',
    'mark_insurance_submissions(uuid,jsonb,uuid)',
    'resubmit_insurance_submission(uuid,uuid,uuid,uuid)',
    'save_employee_leave_entry(uuid,uuid,jsonb,jsonb,uuid)',
    'set_client_profile_status(uuid,uuid,text,date,date,text,uuid)',
  ]);
  assert.deepEqual(grantsOf('mark_insurance_submissions'), ['service_role']);
  assert.deepEqual(grantsOf('resubmit_insurance_submission'), ['service_role']);
  assert.deepEqual(grantsOf('list_students_roster'), ['service_role']);
  assert.deepEqual(grantsOf('set_client_profile_status'), ['service_role']);
  assert.deepEqual(grantsOf('billing_charge_facts'), ['service_role']);
  assert.deepEqual(grantsOf('save_employee_leave_entry'), ['service_role']);
  assert.deepEqual(grantsOf('hmo_moved_submissions'), ['service_role']);
  assert.deepEqual(grantsOf('cancel_employee_leave_entry'), ['service_role']);
});

test('the removed functions are not in the snapshot and not in the matrix', () => {
  const removedKeys = REMOVED_FUNCTIONS.map((entry) => keyOfSignature(entry.signature));
  assert.deepEqual(removedKeys.sort(), [
    'batch_sync_lesson_ledger_entries(uuid,uuid,uuid,jsonb)',
    'create_commitment_and_ledger_entry(uuid,uuid,uuid,text,integer,integer,uuid,text,boolean,timestamp with time zone,jsonb,uuid,uuid,uuid)',
    'create_commitment_transfer_atomic(uuid,uuid,integer,uuid,uuid,uuid,text,integer,timestamp with time zone,text,uuid)',
    'ensure_hmo_authorization_and_link_commitment(uuid,jsonb,uuid)',
    'get_my_org_ids()',
    'schema_execute_statements_v1(text[],boolean,text)',
    'schema_run_selects_v1(text[])',
    'update_commitment_and_record_delta(uuid,uuid,uuid,uuid,text,integer,integer,uuid,text,boolean,timestamp with time zone,jsonb)',
  ]);
  for (const key of removedKeys) {
    assert.ok(!byKey.has(key), key);
  }
  assert.doesNotMatch(SETUP_SQL_SCRIPT, /FUNCTION\s+public\.(schema_run_selects_v1|schema_execute_statements_v1|get_my_org_ids|create_commitment_transfer_atomic|ensure_hmo_authorization_and_link_commitment|create_commitment_and_ledger_entry|update_commitment_and_record_delta|batch_sync_lesson_ledger_entries|get_student_remaining_balance)\s*\(/i);
});

test('no SECURITY DEFINER function is granted to anon, PUBLIC or app_user (anon is a member of app_user)', () => {
  assert.match(SETUP_SQL_SCRIPT, /GRANT app_user TO postgres, authenticated, anon;/);
  for (const entry of FUNCTION_EXECUTE_GRANTS) {
    for (const role of ['anon', 'PUBLIC', 'app_user']) {
      assert.ok(!entry.grants.includes(role), `${entry.signature} → ${role}`);
    }
  }
});

test('server-only functions are granted to service_role alone; browser functions to authenticated', () => {
  for (const name of [
    'list_pending_session_reports',
    'get_public_base_tables',
    'schema_introspection_v1',
  ]) {
    assert.deepEqual(grantsOf(name), ['service_role'], name);
  }
  for (const name of ['ensure_my_profile_exists', 'create_organization', 'get_active_org_id']) {
    assert.deepEqual(grantsOf(name), ['authenticated'], name);
  }
  assert.deepEqual(grantsOf('setup_assistant_diagnostics'), ['authenticated', 'service_role']);
});

// ------------------------------------------------------------------ migration 0006

test('migration 0006 covers every SECURITY DEFINER entry with the same roles as the matrix', () => {
  // 0006 is applied and never edited. Functions added after it (list_students_roster) get their
  // privileges from the snapshot's last section. A later privilege change needs a new migration and
  // an update of this test.
  const rows = [...migration.matchAll(/\('(public\.[^']+)', '([^']*)'\)/g)]
    .map((match) => ({ signature: match[1], grants: match[2] }));
  const definers = findSecurityDefinerFunctions(SETUP_SQL_SCRIPT);
  // SECURITY DEFINER functions added after 0006: the snapshot's last section grants them.
  const addedAfter0006 = new Set(['public.purge_expired_audit_log()']);
  const definerEntries = FUNCTION_EXECUTE_GRANTS
    .filter((entry) => definers.has(keyOfSignature(entry.signature)) && !addedAfter0006.has(entry.signature));
  // Functions 0006 granted that a later migration removed (REMOVED_FUNCTIONS, migration after 0006).
  const removedLater = REMOVED_FUNCTIONS.filter((entry) => entry.migration !== '0006');
  assert.equal(rows.length, definerEntries.length + removedLater.length);
  for (const entry of removedLater) {
    assert.ok(rows.some((row) => row.signature === entry.signature), `0006 granted ${entry.signature}`);
  }
  for (const entry of definerEntries) {
    const row = rows.find((candidate) => candidate.signature === entry.signature);
    assert.ok(row, `missing in 0006: ${entry.signature}`);
    assert.equal(row.grants, entry.grants.join(', '), entry.signature);
  }
  assert.match(migration, /REVOKE ALL ON FUNCTION %s FROM PUBLIC, anon, authenticated, service_role, app_user/);
});

test('migration 0006 drops the removed functions without CASCADE and checks they are gone', () => {
  assert.doesNotMatch(migration, /CASCADE/i);
  for (const entry of REMOVED_FUNCTIONS.filter((removed) => removed.migration === '0006')) {
    assert.ok(migration.includes(`DROP FUNCTION IF EXISTS ${entry.signature} RESTRICT;`), entry.signature);
    assert.ok(migration.includes(`'${entry.signature}'`), `not checked: ${entry.signature}`);
  }
});

test('migration 0020 drops the old finance functions without CASCADE and fails if one is still there', () => {
  const cleanup = fs.readFileSync(new URL('../database/migrations/0020_remove_legacy_billing.sql', import.meta.url), 'utf8');
  assert.doesNotMatch(cleanup, /CASCADE/i);
  const dropped = REMOVED_FUNCTIONS.filter((removed) => removed.migration === '0020');
  assert.equal(dropped.length, 5);
  for (const entry of dropped) {
    assert.ok(cleanup.includes(`DROP FUNCTION IF EXISTS ${entry.signature} RESTRICT;`), entry.signature);
    const name = entry.signature.slice('public.'.length, entry.signature.indexOf('('));
    assert.ok(cleanup.includes(`'${name}'`), `not checked: ${name}`);
  }
  assert.ok(cleanup.indexOf('RAISE EXCEPTION') < cleanup.indexOf("VALUES ('0020_remove_legacy_billing')"));
});

test('migration 0006 checks the effective privileges and raises before it records itself', () => {
  const raiseAt = migration.indexOf('RAISE EXCEPTION');
  const recordAt = migration.indexOf("VALUES ('0006_function_execute_privileges')");
  assert.ok(raiseAt > 0 && recordAt > raiseAt);
  assert.match(migration, /has_function_privilege\(v_role, v_oid, 'EXECUTE'\)/);
  assert.match(migration, /ARRAY\['anon', 'authenticated', 'service_role', 'app_user'\]/);
  assert.match(migration, /AND p\.prosecdef/);
  assert.match(migration, /grantee = 0/);
  assert.match(migration, /^BEGIN;/m);
  assert.match(migration, /^COMMIT;/m);
});

// ------------------------------------------------------------------ signatures

test('identity argument types ignore names, defaults and OUT parameters and resolve aliases', () => {
  assert.deepEqual(identityArgTypes('p_org_id uuid, p_at timestamptz DEFAULT now(), OUT total int, p_ids uuid[]'),
    ['uuid', 'timestamp with time zone', 'uuid[]']);
  assert.deepEqual(identityArgTypes('timestamp with time zone, character varying(20), double precision'),
    ['timestamp with time zone', 'character varying', 'double precision']);
  assert.deepEqual(identityArgTypes('allow_destructive boolean DEFAULT false, confirmation_phrase text DEFAULT null'),
    ['boolean', 'text']);
  assert.equal(keyOfSignature('public.f(int, bool)'), 'f(integer,boolean)');
});

// ------------------------------------------------------------------ the checker, on fixtures

const definer = (params) => `CREATE OR REPLACE FUNCTION public.f(${params})\nRETURNS void\nLANGUAGE sql\nSECURITY DEFINER\nAS $$ SELECT 1 $$;\n`;
const sectionFor = (entries) => `${PRIVILEGES_SECTION_MARKER}\n${entries.flatMap(expectedStatements).join('\n')}\n`;
const fUuid = { signature: 'public.f(uuid)', grants: ['service_role'] };
const fText = { signature: 'public.f(text)', grants: ['authenticated'] };

test('checker: a correct fixture passes', () => {
  assert.deepEqual(checkFunctionPrivileges(definer('p uuid') + sectionFor([fUuid]), [fUuid], []), []);
});

test('checker: two overloads of one name fail when one is missing from the matrix', () => {
  const sql = definer('p uuid') + definer('p text') + sectionFor([fUuid]);
  const problems = checkFunctionPrivileges(sql, [fUuid], []);
  assert.ok(problems.some((problem) => problem.includes('public.f(text) has no entry')), problems.join('\n'));
  assert.ok(!problems.some((problem) => problem.includes('public.f(uuid) has no entry')), problems.join('\n'));
});

test('checker: two overloads of one name pass when both are in the matrix and the section', () => {
  const sql = definer('p uuid') + definer('p text') + sectionFor([fUuid, fText]);
  assert.deepEqual(checkFunctionPrivileges(sql, [fUuid, fText], []), []);
});

test('checker: an overload missing from the section fails even when the other one is there', () => {
  const sql = definer('p uuid') + definer('p text') + sectionFor([fUuid]);
  const problems = checkFunctionPrivileges(sql, [fUuid, fText], []);
  assert.ok(problems.some((problem) => problem.includes('must revoke public.f(text)')), problems.join('\n'));
});

test('checker: a matrix entry with no such function fails', () => {
  const problems = checkFunctionPrivileges(definer('p uuid') + sectionFor([fUuid, fText]), [fUuid, fText], []);
  assert.ok(problems.some((problem) => problem.includes('public.f(text) has an entry but')), problems.join('\n'));
});

test('checker: an invoker function needs no entry', () => {
  const invoker = 'CREATE FUNCTION public.h() RETURNS void LANGUAGE sql AS $$ SELECT 1 $$;\n';
  assert.deepEqual(checkFunctionPrivileges(definer('p uuid') + invoker + sectionFor([fUuid]), [fUuid], []), []);
});

test('checker: a removed function that is created again fails', () => {
  const removed = [{ signature: 'public.f(text)' }];
  const sql = definer('p uuid') + definer('p text') + sectionFor([fUuid]);
  const problems = checkFunctionPrivileges(sql, [fUuid], removed);
  assert.ok(problems.some((problem) => problem.includes('public.f(text) was removed')), problems.join('\n'));
});

test('checker: revoking only from PUBLIC is not enough', () => {
  const weak = `${PRIVILEGES_SECTION_MARKER}\nREVOKE ALL ON FUNCTION public.f(uuid) FROM PUBLIC;\nGRANT EXECUTE ON FUNCTION public.f(uuid) TO service_role;\n`;
  const problems = checkFunctionPrivileges(definer('p uuid') + weak, [fUuid], []);
  assert.ok(problems.some((problem) => problem.includes('must revoke public.f(uuid)')), problems.join('\n'));
});

test('checker: a grant outside the section fails', () => {
  const early = 'GRANT EXECUTE ON FUNCTION public.f(uuid) TO authenticated, service_role;\n';
  const problems = checkFunctionPrivileges(definer('p uuid') + early + sectionFor([fUuid]), [fUuid], []);
  assert.ok(problems.some((problem) => problem.includes('granted before the privileges section')), problems.join('\n'));
});

test('checker: an extra or different grant inside the section fails', () => {
  const reopened = `${sectionFor([fUuid])}GRANT EXECUTE ON FUNCTION public.f(uuid) TO authenticated;\n`;
  const problems = checkFunctionPrivileges(definer('p uuid') + reopened, [fUuid], []);
  assert.ok(problems.some((problem) => problem.includes('2 GRANT statements')), problems.join('\n'));

  const wrongRole = `${PRIVILEGES_SECTION_MARKER}\n${expectedStatements(fUuid)[0]}\nGRANT EXECUTE ON FUNCTION public.f(uuid) TO authenticated;\n`;
  const wrongProblems = checkFunctionPrivileges(definer('p uuid') + wrongRole, [fUuid], []);
  assert.ok(wrongProblems.some((problem) => problem.includes('expected service_role')), wrongProblems.join('\n'));
});

test('checker: an entry granted to app_user fails', () => {
  const viaAppUser = { signature: 'public.f(uuid)', grants: ['authenticated', 'app_user'] };
  const problems = checkFunctionPrivileges(definer('p uuid') + sectionFor([viaAppUser]), [viaAppUser], []);
  assert.ok(problems.some((problem) => problem.includes('must not be granted to app_user')), problems.join('\n'));
});

test('checker: a function created after the section fails', () => {
  const problems = checkFunctionPrivileges(sectionFor([fUuid]) + definer('p uuid'), [fUuid], []);
  assert.ok(problems.some((problem) => problem.includes('after every CREATE FUNCTION')), problems.join('\n'));
});

test('checker: a missing section fails', () => {
  const problems = checkFunctionPrivileges(definer('p uuid'), [fUuid], []);
  assert.ok(problems.some((problem) => problem.includes('is missing')), problems.join('\n'));
});
