import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

import { SETUP_SQL_SCRIPT } from '../database/setup-sql.js';
import {
  FUNCTION_EXECUTE_GRANTS,
  PRIVILEGES_SECTION_MARKER,
  checkFunctionPrivileges,
  expectedStatements,
  findSecurityDefinerFunctions,
  functionName,
} from '../database/function-privileges.js';

const repoRoot = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const migration = fs.readFileSync(
  path.join(repoRoot, 'database/migrations/0006_function_execute_privileges.sql'),
  'utf8',
);

const byName = new Map(FUNCTION_EXECUTE_GRANTS.map((entry) => [functionName(entry.signature), entry]));

test('the snapshot passes the function privileges check', () => {
  assert.deepEqual(checkFunctionPrivileges(SETUP_SQL_SCRIPT), []);
});

test('every SECURITY DEFINER function in the snapshot has exactly one entry', () => {
  const definers = [...findSecurityDefinerFunctions(SETUP_SQL_SCRIPT)].sort();
  assert.equal(definers.length, 15);
  assert.deepEqual(definers, [...byName.keys()].sort());
  assert.equal(byName.size, FUNCTION_EXECUTE_GRANTS.length);
});

test('no SECURITY DEFINER function is granted to anon, PUBLIC or app_user (anon is a member of app_user)', () => {
  assert.match(SETUP_SQL_SCRIPT, /GRANT app_user TO postgres, authenticated, anon;/);
  for (const entry of FUNCTION_EXECUTE_GRANTS) {
    for (const role of ['anon', 'PUBLIC', 'app_user']) {
      assert.ok(!entry.grants.includes(role), `${entry.signature} → ${role}`);
    }
  }
});

test('the sensitive functions stay closed to the browser roles', () => {
  const closed = ['schema_execute_statements_v1', 'schema_run_selects_v1'];
  for (const name of closed) {
    assert.deepEqual(byName.get(name).grants, [], name);
  }
  const serverOnly = [
    'list_pending_session_reports',
    'get_public_base_tables',
    'schema_introspection_v1',
    'create_commitment_transfer_atomic',
    'ensure_hmo_authorization_and_link_commitment',
    'create_commitment_and_ledger_entry',
    'update_commitment_and_record_delta',
    'batch_sync_lesson_ledger_entries',
  ];
  for (const name of serverOnly) {
    assert.deepEqual(byName.get(name).grants, ['service_role'], name);
  }
  const browser = ['ensure_my_profile_exists', 'create_organization', 'get_active_org_id', 'setup_assistant_diagnostics'];
  for (const name of browser) {
    assert.ok(byName.get(name).grants.includes('authenticated'), name);
  }
});

test('the migration applies the same roles as the snapshot for every function', () => {
  const rows = [...migration.matchAll(/\('(public\.[^']+)', '([^']*)'\)/g)]
    .map((match) => ({ signature: match[1], grants: match[2] }));
  assert.equal(rows.length, FUNCTION_EXECUTE_GRANTS.length);
  for (const entry of FUNCTION_EXECUTE_GRANTS) {
    const row = rows.find((candidate) => candidate.signature === entry.signature);
    assert.ok(row, `missing in 0006: ${entry.signature}`);
    assert.equal(row.grants, entry.grants.join(', '), entry.signature);
  }
  assert.match(migration, /REVOKE ALL ON FUNCTION %s FROM PUBLIC, anon, authenticated, service_role, app_user/);
  assert.match(migration, /INSERT INTO public\.schema_migrations[\s\S]*'0006_function_execute_privileges'/);
});

// The checker itself, on small fixtures.
const entry = { signature: 'public.f(uuid)', grants: ['service_role'] };
const create = 'CREATE OR REPLACE FUNCTION public.f(p uuid)\nRETURNS void\nLANGUAGE sql\nSECURITY DEFINER\nAS $$ SELECT 1 $$;\n';
const section = `${PRIVILEGES_SECTION_MARKER}\n${expectedStatements(entry).join('\n')}\n`;

test('checker: a correct fixture passes', () => {
  assert.deepEqual(checkFunctionPrivileges(create + section, [entry]), []);
});

test('checker: a SECURITY DEFINER function without an entry fails', () => {
  const extra = 'CREATE FUNCTION public.g() RETURNS void LANGUAGE sql SECURITY DEFINER AS $fn$ SELECT 1 $fn$;\n';
  const problems = checkFunctionPrivileges(create + extra + section, [entry]);
  assert.equal(problems.length, 1);
  assert.match(problems[0], /public\.g has no entry/);
});

test('checker: an invoker function needs no entry', () => {
  const invoker = 'CREATE FUNCTION public.h() RETURNS void LANGUAGE sql AS $$ SELECT 1 $$;\n';
  assert.deepEqual(checkFunctionPrivileges(create + invoker + section, [entry]), []);
});

test('checker: revoking only from PUBLIC is not enough', () => {
  const weak = `${PRIVILEGES_SECTION_MARKER}\nREVOKE ALL ON FUNCTION public.f(uuid) FROM PUBLIC;\nGRANT EXECUTE ON FUNCTION public.f(uuid) TO service_role;\n`;
  const problems = checkFunctionPrivileges(create + weak, [entry]);
  assert.ok(problems.some((problem) => problem.includes('missing: REVOKE ALL')), problems.join('\n'));
});

test('checker: a grant outside the section fails', () => {
  const early = 'GRANT EXECUTE ON FUNCTION public.f(uuid) TO authenticated, service_role;\n';
  const problems = checkFunctionPrivileges(create + early + section, [entry]);
  assert.ok(problems.some((problem) => problem.includes('granted before the privileges section')), problems.join('\n'));
});

test('checker: an extra grant inside the section fails', () => {
  const reopened = `${section}GRANT EXECUTE ON FUNCTION public.f(uuid) TO authenticated;\n`;
  const problems = checkFunctionPrivileges(create + reopened, [entry]);
  assert.ok(problems.some((problem) => problem.includes('2 GRANT statements')), problems.join('\n'));
});

test('checker: a function created after the section fails', () => {
  const problems = checkFunctionPrivileges(section + create, [entry]);
  assert.ok(problems.some((problem) => problem.includes('after every CREATE FUNCTION')), problems.join('\n'));
});

test('checker: an entry granted to app_user fails', () => {
  const viaAppUser = { signature: 'public.f(uuid)', grants: ['authenticated', 'app_user'] };
  const sectionWithAppUser = `${PRIVILEGES_SECTION_MARKER}\n${expectedStatements(viaAppUser).join('\n')}\n`;
  const problems = checkFunctionPrivileges(create + sectionWithAppUser, [viaAppUser]);
  assert.ok(problems.some((problem) => problem.includes('must not be granted to app_user')), problems.join('\n'));
});

test('checker: a missing section fails', () => {
  const problems = checkFunctionPrivileges(create, [entry]);
  assert.ok(problems.some((problem) => problem.includes('is missing')), problems.join('\n'));
});
